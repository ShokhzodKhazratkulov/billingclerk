"use client";

import { useMemo, useState } from "react";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/kit/dialog";
import { Input } from "@/components/kit/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { formatUSD, toDollars } from "@/lib/money";
import { COD_POLICY_LABELS, COD_SETTLEMENT_POLICIES, type CodSettlementPolicy } from "@/lib/settlement-policy";
import {
  COD_OUTCOMES,
  CONFIRMED_AS_PROPOSED,
  codOutcomeReason,
  inferCodOutcome,
  parseAppliedCents,
  type CodOutcome,
} from "@/lib/cod-outcome";
import {
  useUpdateSettlementProposal,
  useUpdateSettlementRecurringWaive,
} from "@/lib/hooks/use-settlement-proposals";
import type { Line, Statement } from "@/components/settlement-preview";

/**
 * COD line review, redesigned after the owner's live smoke-test.
 *
 * The first version required a free-text reason (>=3 chars) on EVERY decision,
 * including "keep the proposed $0.00 exactly as it is" — so the owner escaped
 * four dialogs by typing "adsad". Friction now scales with risk instead:
 *
 * - Confirm as proposed = one click, stamps CONFIRMED_AS_PROPOSED. The click
 *   is the acknowledgement; the server audits who/when. Zero typing.
 * - Adjusting = a structured outcome choice (collected in full / not collected
 *   / partial / office / other) that GENERATES the audit reason. Free text is
 *   an optional detail, required only for "other".
 *
 * The finalize gate (route.ts unreconciledCod) is untouched: overrideReason
 * presence is still the server-enforced acknowledgement channel.
 */
function CodLineEditor({
  statement,
  line,
  onUpdated,
  busy = false,
}: {
  statement: Statement;
  line: Line;
  onUpdated: (statement: Statement) => void;
  /** True while the parent's batch confirm is in flight — every action here
   *  would race it on expectedVersion and 409, so hold the buttons. */
  busy?: boolean;
}) {
  const update = useUpdateSettlementProposal();
  const confirmed = Boolean(line.overrideReason);
  // Confirmed lines collapse to a compact receipt row; "Edit" re-opens the
  // adjust form. Unconfirmed lines lead with Confirm-as-proposed.
  const [adjusting, setAdjusting] = useState(false);
  const [amount, setAmount] = useState(String(toDollars(line.amountCents)));
  const [policy, setPolicy] = useState<CodSettlementPolicy>(line.codPolicy ?? "off");
  // Re-editing a stamped line seeds the outcome from the stored reason so the
  // select reflects what was recorded, not a "full" default that would silently
  // re-stamp a "Not collected" line as collected-in-full.
  const seeded = line.overrideReason
    ? inferCodOutcome(line.overrideReason)
    : { outcome: "full" as CodOutcome, detail: "" };
  const [outcome, setOutcome] = useState<CodOutcome>(seeded.outcome);
  const [detail, setDetail] = useState(seeded.detail);
  const pending = update.isPending || busy;

  const setCodPolicy = (value: CodSettlementPolicy) => {
    setPolicy(value);
    const snapshot = line.sourceSnapshot;
    const maximum = value === "full"
      ? snapshot?.allocatedGrossCents
      : value === "companyShare"
        ? snapshot?.companyShareCents
        : 0;
    setAmount(String(toDollars(maximum ?? 0)));
  };

  const mutate = async (input: { amountCents?: number; codPolicy?: CodSettlementPolicy; reason: string }) => {
    if (!statement.id || !line.id || statement.version == null) return;
    try {
      const next = await update.mutateAsync({
        settlementId: statement.id,
        lineId: line.id,
        expectedVersion: statement.version,
        action: "adjust",
        ...input,
      });
      onUpdated(next);
      toast.success("COD decision recorded.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update proposal.");
    }
  };

  // One click, no typing: the amount and policy stay exactly as proposed, so
  // the only thing being written is the acknowledgement stamp.
  const confirmAsProposed = () =>
    mutate({ amountCents: line.amountCents, reason: CONFIRMED_AS_PROPOSED });

  const applyAdjustment = () => {
    const cents = parseAppliedCents(amount);
    if (!Number.isFinite(cents)) {
      toast.error("Enter the applied amount in dollars.");
      return;
    }
    const reason = codOutcomeReason(outcome, cents, detail);
    if (reason == null) {
      toast.error("Describe the reason — “Other” needs a few words.");
      return;
    }
    void mutate({ amountCents: cents, codPolicy: policy, reason });
  };

  if (confirmed && !adjusting) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{line.label}</p>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="text-success" aria-hidden>✓</span>
            {formatUSD(line.amountCents)} · {line.overrideReason}
          </p>
        </div>
        <Button variant="ghost" size="sm" disabled={pending} onClick={() => setAdjusting(true)}>
          Edit
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{line.label}</p>
          <p className="text-xs text-muted-foreground">
            Proposed {formatUSD(line.proposedAmountCents ?? line.amountCents)}
          </p>
        </div>
        <span className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[10px] font-medium uppercase">
          COD
        </span>
      </div>

      {!adjusting ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={() => setAdjusting(true)}>
            Adjust…
          </Button>
          <Button disabled={pending} onClick={() => void confirmAsProposed()}>
            Confirm as proposed
          </Button>
        </div>
      ) : (
        <>
          <Select value={policy} onValueChange={(value) => setCodPolicy(value as CodSettlementPolicy)}>
            <SelectTrigger aria-label={`COD policy for ${line.label}`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {COD_SETTLEMENT_POLICIES.map((value) => (
                <SelectItem key={value} value={value}>{COD_POLICY_LABELS[value]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="number"
            min={0}
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            aria-label={`Applied amount for ${line.label}`}
          />
          <Select value={outcome} onValueChange={(value) => setOutcome(value as CodOutcome)}>
            <SelectTrigger aria-label={`Outcome for ${line.label}`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {COD_OUTCOMES.map(({ value, label }) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
            placeholder={outcome === "other" ? "Reason (required)" : "Detail (optional)"}
            aria-label={`Detail for ${line.label}`}
            maxLength={400}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={pending} onClick={() => setAdjusting(false)}>
              Cancel
            </Button>
            <Button disabled={pending} onClick={applyAdjustment}>
              Apply decision
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Claims keep the typed confirmation (owner rule: real claim money is always
 *  accepted, adjusted, or removed with an explicit written reason). */
function ClaimLineEditor({
  statement,
  line,
  onUpdated,
  busy = false,
}: {
  statement: Statement;
  line: Line;
  onUpdated: (statement: Statement) => void;
  busy?: boolean;
}) {
  const update = useUpdateSettlementProposal();
  const pending = update.isPending || busy;
  const [amount, setAmount] = useState(String(toDollars(line.amountCents)));
  const [reason, setReason] = useState(line.overrideReason ?? "");

  const mutate = async (action: "adjust" | "remove") => {
    if (!statement.id || !line.id || statement.version == null) return;
    if (reason.trim().length < 3) {
      toast.error("Enter a short reason for the claim decision.");
      return;
    }
    const cents = parseAppliedCents(amount);
    if (action === "adjust" && !Number.isFinite(cents)) {
      toast.error("Enter the applied amount in dollars.");
      return;
    }
    try {
      const next = await update.mutateAsync({
        settlementId: statement.id,
        lineId: line.id,
        expectedVersion: statement.version,
        action,
        ...(action === "adjust" ? { amountCents: cents } : {}),
        reason: reason.trim(),
      });
      onUpdated(next);
      toast.success(action === "remove" ? "Claim proposal removed." : "Proposal updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update proposal.");
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{line.label}</p>
          <p className="text-xs text-muted-foreground">
            Proposed {formatUSD(line.proposedAmountCents ?? line.amountCents)}
          </p>
        </div>
        <span className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[10px] font-medium uppercase">
          Claim
        </span>
      </div>
      <Input
        type="number"
        min={0}
        step="0.01"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        aria-label={`Applied amount for ${line.label}`}
      />
      <Input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Reason to accept, adjust, or remove"
        aria-label={`Reason for ${line.label}`}
        maxLength={500}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" className="text-danger" disabled={pending} onClick={() => void mutate("remove")}>
          Remove proposal
        </Button>
        <Button disabled={pending} onClick={() => void mutate("adjust")}>
          Apply decision
        </Button>
      </div>
    </div>
  );
}

function RecurringLineEditor({
  statement,
  line,
  onUpdated,
  busy = false,
}: {
  statement: Statement;
  line: Line;
  onUpdated: (statement: Statement) => void;
  busy?: boolean;
}) {
  const update = useUpdateSettlementRecurringWaive();
  const pending = update.isPending || busy;
  const [reason, setReason] = useState(line.waivedReason ?? "");
  const waived = line.waivedAt != null;
  const mutate = async () => {
    if (!statement.id || !line.id || statement.version == null || reason.trim().length < 3) {
      toast.error("Enter a short reason for the waiver decision.");
      return;
    }
    try {
      const next = await update.mutateAsync({
        settlementId: statement.id,
        lineId: line.id,
        expectedVersion: statement.version,
        waived: !waived,
        reason: reason.trim(),
      });
      onUpdated(next);
      toast.success(waived ? "Recurring charge restored." : "Recurring charge waived.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update recurring waiver.");
    }
  };
  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className={waived ? "text-sm font-medium line-through text-muted-foreground" : "text-sm font-medium"}>{line.label}</p>
          <p className="text-xs text-muted-foreground">{formatUSD(line.amountCents)} recurring charge</p>
        </div>
        <span className="rounded-md border border-border bg-muted/40 px-2 py-1 text-[10px] font-medium uppercase">
          {waived ? "Waived" : "Recurring"}
        </span>
      </div>
      <Input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder={waived ? "Reason to restore" : "Reason for this statement-only waiver"}
        aria-label={`Waiver reason for ${line.label}`}
        maxLength={500}
      />
      <div className="flex justify-end">
        <Button variant={waived ? "outline" : "default"} disabled={pending} onClick={() => void mutate()}>
          {waived ? "Restore charge" : "Waive this statement"}
        </Button>
      </div>
    </div>
  );
}

export function SettlementProposalDialog({
  statement,
  onClose,
  onUpdated,
}: {
  statement: Statement | null;
  onClose: () => void;
  onUpdated: (statement: Statement) => void;
}) {
  const update = useUpdateSettlementProposal();

  // Exceptions-first: unconfirmed COD, then unconfirmed claims (both still
  // block finalize), then everything already decided as compact receipts.
  const { codPending, claimPending, decided, recurringLines } = useMemo(() => {
    const lines = statement?.lines ?? [];
    return {
      codPending: lines.filter((l) => l.sourceType === "cod" && !l.overrideReason),
      claimPending: lines.filter((l) => l.sourceType === "claim" && !l.overrideReason),
      decided: lines.filter(
        (l) => (l.sourceType === "cod" || l.sourceType === "claim") && Boolean(l.overrideReason)
      ),
      recurringLines: lines.filter((l) => l.sourceType === "recurring"),
    };
  }, [statement]);
  const hasAny =
    codPending.length + claimPending.length + decided.length + recurringLines.length > 0;

  // Batch confirm: one click stamps every pending COD line at its proposed
  // amount. Sequential, version-threaded — each PATCH bumps the statement
  // version and the endpoint runs an optimistic expectedVersion check, so
  // parallel writes would 409 against each other (same pattern as the
  // finalize CodReconcileDialog).
  const confirmAllAsProposed = async () => {
    if (!statement?.id || statement.version == null) return;
    // onUpdated after EVERY successful PATCH, not once at the end: each
    // iteration is an independently committed audit action, so a mid-batch
    // failure must leave local state reflecting exactly the lines the server
    // already stamped (C-4) — the survivors stay pending, nothing shows stale.
    let confirmedCount = 0;
    try {
      let version = statement.version;
      for (const line of codPending) {
        if (!line.id) continue;
        const latest = await update.mutateAsync({
          settlementId: statement.id,
          lineId: line.id,
          expectedVersion: version,
          action: "adjust",
          amountCents: line.amountCents,
          reason: CONFIRMED_AS_PROPOSED,
        });
        if (latest.version == null) {
          throw new Error("Statement version missing from response.");
        }
        version = latest.version;
        confirmedCount += 1;
        onUpdated(latest);
      }
      toast.success(
        codPending.length === 1
          ? "COD line confirmed as proposed."
          : `${codPending.length} COD lines confirmed as proposed.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to confirm COD lines.";
      toast.error(
        confirmedCount > 0
          ? `Confirmed ${confirmedCount} of ${codPending.length}, then: ${message}`
          : message
      );
    }
  };

  return (
    <Dialog open={statement !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review settlement proposals</DialogTitle>
          <DialogDescription>
            Confirm COD lines with one click, adjust what differs, or waive a recurring charge for this statement only. Every change is server-enforced and audited.
          </DialogDescription>
        </DialogHeader>
        {!hasAny ? (
          <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
            This Draft has no COD or claim proposals.
          </p>
        ) : (
          <div className="space-y-3">
            {codPending.length > 1 && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-4 py-2.5">
                <p className="text-sm text-muted-foreground">
                  {codPending.length} COD lines awaiting review
                </p>
                <Button size="sm" disabled={update.isPending} onClick={() => void confirmAllAsProposed()}>
                  {update.isPending ? "Confirming…" : "Confirm all as proposed"}
                </Button>
              </div>
            )}
            {codPending.map((line) => (
              <CodLineEditor
                key={`${line.id}-${statement?.version}`}
                statement={statement!}
                line={line}
                onUpdated={onUpdated}
                busy={update.isPending}
              />
            ))}
            {claimPending.map((line) => (
              <ClaimLineEditor
                key={`${line.id}-${statement?.version}`}
                statement={statement!}
                line={line}
                onUpdated={onUpdated}
                busy={update.isPending}
              />
            ))}
            {decided.map((line) =>
              line.sourceType === "cod" ? (
                <CodLineEditor
                  key={`${line.id}-${statement?.version}`}
                  statement={statement!}
                  line={line}
                  onUpdated={onUpdated}
                  busy={update.isPending}
                />
              ) : (
                <ClaimLineEditor
                  key={`${line.id}-${statement?.version}`}
                  statement={statement!}
                  line={line}
                  onUpdated={onUpdated}
                  busy={update.isPending}
                />
              )
            )}
            {recurringLines.map((line) => (
              <RecurringLineEditor
                key={`${line.id}-${statement?.version}`}
                statement={statement!}
                line={line}
                onUpdated={onUpdated}
                busy={update.isPending}
              />
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
