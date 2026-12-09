"use client";

/**
 * THE BULK BAR — the selection summary and the typed-dollar confirmation.
 *
 * ── WHY THE OPERATOR TYPES A NUMBER (owner ruling D5) ──────────────────────
 * "Capped, defaulting low, TYPED TOTAL-DOLLARS CONFIRMATION, per-item
 * precondition re-derive, N independent transactions under one batch receipt."
 * The typed total is the part that resists muscle memory: an "OK" button is
 * clicked by a person who has stopped reading, and a person who types
 * `12,480.00` has read `12,480.00`.
 *
 * AND IT GATES NOTHING HERE. The number is sent as integer cents and the SERVER
 * re-reads every selected card's exposure, sums it itself, and refuses unless
 * its own sum matches exactly (`src/lib/inbox/bulk.ts`). This component's
 * equality check exists to give immediate feedback, not to authorize — if the
 * two ever disagree, the server's refusal is the one that decides, and its
 * `serverTotalCents` is shown so the operator learns the screen was stale.
 *
 * ── UNPRICED CARDS ARE NOT SELECTABLE ──────────────────────────────────────
 * `exposureCents === null` means "no exposure is derivable" — a finding, never
 * 0 (C-5). It cannot contribute to a total anyone can confirm, so the surface
 * does not offer it, and the server refuses it by name if it arrives anyway.
 *
 * C-8: catalog + list-types + money are all zero-server modules.
 */
import { useMemo, useState } from "react";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { formatUSD, toCents } from "@/lib/money";
import { findInboxAction, type InboxActionDefinition } from "@/lib/inbox/actions/catalog";
import { mintInboxBatchKey, useInboxBulkAction } from "@/lib/hooks/use-inbox-bulk";
import type { InboxListItem } from "@/lib/inbox/list-types";

/**
 * The ONE action a selection can be batched under.
 *
 * Derived from the selection, not chosen by the operator: an action is offered
 * only when EVERY selected card lists it in the server-computed
 * `allowedActions` AND the catalog marks it `bulkEligible`. A batch whose
 * members do not all permit the same verb is not a batch — it is a mixed
 * selection, and running it would mean deciding what to do about the members
 * that cannot.
 */
function commonBulkAction(selected: readonly InboxListItem[]): InboxActionDefinition | null {
  if (selected.length === 0) return null;
  const first = selected[0];
  // A typed dollar total may describe ONE exposure basis only. The server
  // repeats this check; this one prevents drawing a misleading confirm dialog.
  if (!selected.every((item) => item.exposureBasis === first.exposureBasis)) return null;
  for (const id of first.allowedActions) {
    const def = findInboxAction(id);
    if (def === null || !def.bulkEligible) continue;
    if (selected.every((item) => item.allowedActions.includes(id))) return def;
  }
  return null;
}

export interface InboxBulkBarProps {
  /** The cards currently ticked, in the server's own order. */
  selected: readonly InboxListItem[];
  onClear: () => void;
}

export function InboxBulkBar({ selected, onClear }: InboxBulkBarProps) {
  const bulk = useInboxBulkAction();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [batchKey, setBatchKey] = useState<string | null>(null);

  const action = useMemo(() => commonBulkAction(selected), [selected]);
  const mixedBasis = selected.some(
    (item) => item.exposureBasis !== selected[0]?.exposureBasis
  );

  // Integer cents, summed as integers. Unpriced cards cannot be selected (the
  // card renderer does not offer the checkbox), so there is no null to coerce.
  const totalCents = useMemo(
    () => selected.reduce((sum, item) => sum + (item.exposureCents ?? 0), 0),
    [selected]
  );
  const unpriced = selected.filter((item) => item.exposureCents === null).length;

  if (selected.length === 0) return null;

  const typedCents = toCents(typed);
  const matches = typed.trim().length > 0 && typedCents === totalCents;

  const confirm = () => {
    if (action === null || batchKey === null) return;
    bulk.mutate(
      {
        actionId: action.id,
        itemIds: selected.map((item) => item.id),
        typedConfirmationCents: typedCents,
        batchKey,
      },
      {
        onSuccess: ({ body }) => {
          if (!body.ok) {
            toast.error(
              body.serverTotalCents === null
                ? body.reason
                : `${body.reason} (the server reads ${formatUSD(body.serverTotalCents)})`
            );
            return;
          }
          // PARTIAL SUCCESS IS A FIRST-CLASS OUTCOME and is reported as one. A
          // batch where six of forty-seven members were skipped is not a
          // failure and it is certainly not a success.
          const message =
            `${body.succeeded} booked` +
            (body.skipped > 0 ? `, ${body.skipped} skipped (they had moved)` : "") +
            (body.failed > 0 ? `, ${body.failed} failed` : "");
          if (body.failed > 0) toast.error(message);
          else if (body.skipped > 0) toast.warning(message);
          else toast.success(message);
          setOpen(false);
          setTyped("");
          onClear();
        },
        onError: (error) => toast.error(error.message),
      }
    );
  };

  return (
    <>
      <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 shadow-lg">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-sm font-medium text-foreground">
            {selected.length} selected
          </span>
          <span className="text-lg font-semibold tabular-nums text-foreground">
            {formatUSD(totalCents)}
          </span>
          {unpriced > 0 && (
            // Should be unreachable — the checkbox is not drawn for an unpriced
            // card — and stated anyway rather than summed as zero.
            <span className="text-xs text-warning">{unpriced} unpriced and cannot be batched</span>
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" size="sm" onClick={onClear}>
            Clear
          </Button>
          <Button
            size="sm"
            disabled={action === null || unpriced > 0}
            title={
              action === null
                ? mixedBasis
                  ? "These cards use different exposure bases and cannot share one dollar confirmation."
                  : "These cards do not share one action that can be run in bulk."
                : action.description
            }
            onClick={() => {
              // The batch key is minted when the intent FORMS — here — so every
              // retry of this confirmation replays rather than re-books.
              if (action !== null) setBatchKey(mintInboxBatchKey(action));
              setTyped("");
              setOpen(true);
            }}
          >
            {action === null ? "No shared action" : action.label}
          </Button>
        </div>
      </div>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setTyped("");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{action?.label}</DialogTitle>
            <DialogDescription>
              {selected.length} cards, {formatUSD(totalCents)} in total. Each one is decided in its
              own transaction and re-checked against live data first — any card that has moved is
              skipped, never booked.
            </DialogDescription>
          </DialogHeader>
          <label className="space-y-2 text-sm" htmlFor="inbox-bulk-confirm">
            <span className="text-foreground">
              Type the total to confirm: <span className="font-semibold tabular-nums">{formatUSD(totalCents)}</span>
            </span>
            <Input
              id="inbox-bulk-confirm"
              value={typed}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          {typed.trim().length > 0 && !matches && (
            <p className="text-xs text-destructive">
              That is {formatUSD(typedCents)}, not {formatUSD(totalCents)}.
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={!matches || bulk.isPending || action === null} onClick={confirm}>
              {bulk.isPending ? "Working…" : `Approve ${formatUSD(totalCents)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
