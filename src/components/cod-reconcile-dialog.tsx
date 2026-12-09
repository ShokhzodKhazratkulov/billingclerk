"use client";

import { useMemo, useState } from "react";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { RadioGroup, RadioGroupItem } from "@/components/kit/radio-group";
import { formatUSD, toCentsStrict, toDollars } from "@/lib/money";
import { useUpdateSettlementProposal } from "@/lib/hooks/use-settlement-proposals";
import type { Statement } from "@/components/settlement-preview";

/** One unreconciled COD line, as returned by the finalize 409. */
export interface UnreconciledCodLine {
  lineId: string;
  loadId: string | null;
  label: string;
  loadNumber: string | null;
  /** Cash the driver collected at delivery — the ceiling for this load. */
  collectedCents: number;
  /** Policy-resolved prefill. */
  proposedCents: number;
}

type Choice = "all" | "some" | "none";

/**
 * COD reconcile — the gate between Finalize and a driver's statement.
 *
 * OWNER RULE (locked): a COD load means the driver already took the customer's
 * cash, so the settlement must net it out. Before this dialog existed, COD
 * finalized silently at its policy-resolved amount and nobody was ever asked
 * whether the cash actually came back (see route.ts unreconciledCod guard).
 *
 * The dialog deliberately asks ONE question — "how much did you get back?" —
 * and shows no policy vocabulary. Policy still computes the prefill server-side;
 * the owner is holding the cash and is the authority on the number. The only
 * ceiling is physical: you cannot recover more than the customer ever paid.
 *
 * Per owner decision, an uncollected remainder is NOT tracked as a carried
 * balance — what is recorded is what is deducted, and the rest is chased
 * off-system.
 */
export function CodReconcileDialog({
  statement,
  lines,
  onClose,
  onReconciled,
}: {
  statement: Statement | null;
  lines: UnreconciledCodLine[];
  onClose: () => void;
  /** Fired once every COD line is stamped, so the caller can re-run Finalize. */
  onReconciled: () => void;
}) {
  const update = useUpdateSettlementProposal();
  const totalCollected = useMemo(
    () => lines.reduce((sum, l) => sum + l.collectedCents, 0),
    [lines]
  );
  const proposedTotal = useMemo(
    () => lines.reduce((sum, l) => sum + l.proposedCents, 0),
    [lines]
  );

  // Seed from the policy prefill: full → "all", zero → "none", else partial.
  const initialChoice: Choice =
    proposedTotal >= totalCollected && totalCollected > 0
      ? "all"
      : proposedTotal <= 0
        ? "none"
        : "some";
  const [choiceOverride, setChoiceOverride] = useState<Choice | null>(null);
  const [customOverride, setCustomOverride] = useState<string | null>(null);
  const choice = choiceOverride ?? initialChoice;
  const custom = customOverride ?? String(toDollars(proposedTotal));

  // NaN when "Some of it" holds an empty/non-numeric/non-positive entry. Kept
  // as NaN (not coerced to 0) so it can never be mistaken for "collected $0" —
  // that is what the "Nothing yet" radio means, and it must be chosen
  // deliberately rather than fallen into by clearing the input.
  const enteredCents =
    choice === "all" ? totalCollected : choice === "none" ? 0 : safeCents(custom);
  const invalidAmount = !Number.isFinite(enteredCents);
  const overCeiling = Number.isFinite(enteredCents) && enteredCents > totalCollected;
  const blocked = invalidAmount || overCeiling;

  const submit = async () => {
    if (!statement?.id || statement.version == null) return;
    // Invalid FIRST: enteredCents is NaN here, so every downstream comparison
    // (including overCeiling) would be false and a garbage entry would sail
    // through as $0.
    if (invalidAmount) {
      toast.error("Enter the amount you collected, or pick “Nothing yet”.");
      return;
    }
    if (overCeiling) {
      toast.error(`That is more than the ${formatUSD(totalCollected)} collected on these loads.`);
      return;
    }

    // Split the entered total across loads largest-collected-first, so a partial
    // recovery lands whole loads rather than smearing cents across every line.
    // Each line is capped at its own collected amount (server enforces this too).
    const ordered = [...lines].sort((a, b) => b.collectedCents - a.collectedCents);
    let remaining = enteredCents;
    const allocations = ordered.map((line) => {
      const take = Math.min(line.collectedCents, remaining);
      remaining -= take;
      return { line, amountCents: take };
    });

    const reason =
      choice === "all"
        ? "COD collected in full from driver"
        : choice === "none"
          ? "COD not collected from driver"
          : `COD partially collected — ${formatUSD(enteredCents)} of ${formatUSD(totalCollected)}`;

    try {
      // Sequential, not parallel: each PATCH bumps the statement version and the
      // endpoint runs an optimistic expectedVersion check, so concurrent writes
      // would collide. Thread the returned version forward.
      let version = statement.version;
      for (const { line, amountCents } of allocations) {
        const next = await update.mutateAsync({
          settlementId: statement.id,
          lineId: line.lineId,
          expectedVersion: version,
          action: "adjust",
          amountCents,
          reason,
        });
        if (next.version == null) {
          throw new Error("Statement version missing from response.");
        }
        version = next.version;
      }
      toast.success(
        enteredCents > 0
          ? `Recorded ${formatUSD(enteredCents)} COD collected.`
          : "Recorded no COD collected."
      );
      onReconciled();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not record the COD amount.");
    }
  };

  const open = statement !== null && lines.length > 0;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        className="sm:max-w-lg"
        afterOpenChange={(nextOpen) => {
          if (nextOpen) return;
          setChoiceOverride(null);
          setCustomOverride(null);
        }}
      >
        <DialogHeader>
          <DialogTitle>COD cash from {statement?.driver?.name ?? "this driver"}</DialogTitle>
          <DialogDescription>
            {lines.length === 1
              ? "This driver collected cash at delivery on 1 load."
              : `This driver collected cash at delivery on ${lines.length} loads.`}{" "}
            Record what came back before finalizing — the amount is deducted from this settlement.
          </DialogDescription>
        </DialogHeader>

        {/* Per-load cash, so the owner can reconcile against actual envelopes. */}
        <ul className="rounded-md border divide-y">
          {lines.map((line) => (
            <li key={line.lineId} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="truncate text-sm">
                {line.loadNumber ? `Load ${line.loadNumber}` : line.label}
              </span>
              <span className="shrink-0 text-sm font-medium tabular-nums">
                {formatUSD(line.collectedCents)}
              </span>
            </li>
          ))}
          <li className="flex items-center justify-between gap-3 px-3 py-2 bg-muted/40">
            <span className="text-sm font-medium">Cash collected</span>
            <span className="shrink-0 text-sm font-semibold tabular-nums">
              {formatUSD(totalCollected)}
            </span>
          </li>
        </ul>

        <fieldset className="mt-1">
          <legend className="text-sm font-medium mb-2">
            How much did you get back from the driver?
          </legend>
          <RadioGroup value={choice} onValueChange={(v) => setChoiceOverride(v as Choice)}>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="all" id="cod-all" />
              <Label htmlFor="cod-all" className="font-normal">
                All of it — {formatUSD(totalCollected)}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="none" id="cod-none" />
              <Label htmlFor="cod-none" className="font-normal">
                Nothing yet — {formatUSD(0)}
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="some" id="cod-some" />
              <Label htmlFor="cod-some" className="font-normal">
                Some of it
              </Label>
              <Input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                aria-label="Amount collected"
                className="h-8 w-32"
                value={custom}
                onFocus={() => setChoiceOverride("some")}
                onChange={(e) => setCustomOverride(e.target.value)}
                disabled={choice !== "some"}
              />
            </div>
          </RadioGroup>
        </fieldset>

        {/* Never formatUSD(enteredCents) while it may be NaN — that renders as
            "$NaN" and reads like a real figure. */}
        <p
          className={blocked ? "text-sm font-medium text-danger" : "text-sm text-muted-foreground"}
          aria-live="polite"
        >
          {invalidAmount
            ? "Enter the amount you collected, or pick “Nothing yet”."
            : overCeiling
              ? `That is more than the ${formatUSD(totalCollected)} collected on these loads.`
              : `Deducting ${formatUSD(enteredCents)} from this settlement.`}
        </p>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={update.isPending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={update.isPending || blocked}>
            {update.isPending ? "Recording…" : "Record & finalize"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Parse the "Some of it" amount, returning NaN for anything unusable.
 *
 * MUST use toCentsStrict, NOT toCents: toCents (money.ts:30) silently returns 0
 * for an empty or non-numeric string rather than throwing, which would make an
 * emptied input read as "$0 collected" — stamping every COD line at zero and
 * finalizing the statement with the driver's cash deduction wiped. toCentsStrict
 * throws on a non-numeric full string AND on a non-positive value, which is
 * exactly the contract this input needs: a genuine zero belongs on the
 * "Nothing yet" radio, not typed into this box. (C-5 money-boundary.)
 */
function safeCents(value: string): number {
  try {
    return toCentsStrict(value);
  } catch {
    return Number.NaN;
  }
}
