"use client";

/**
 * Driver escrow (ACC-8) on the driver profile: the plan, the DERIVED balance,
 * a pending release, and the ledger of statement lines behind the number.
 * Money is typed in dollars and becomes integer cents through money.ts at
 * the edge (C-5). Write affordances mirror the route gates (C-2).
 */
import * as React from "react";
import { Modal } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button, KitButton } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Switch } from "@/components/kit/switch";
import { Textarea } from "@/components/kit/textarea";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import { formatDateUTC } from "@/lib/date-utils";
import { canManageEscrow } from "@/lib/escrow/permissions";
import { escrowReleaseSchema, escrowUpsertSchema } from "@/lib/escrow/validation";
import { ESCROW_STATUS_LABELS, isEscrowStatus } from "@/lib/escrow/vocabulary";
import { useUpdateDriver } from "@/lib/hooks/use-drivers";
import { useCancelEscrowRelease, useEscrow, useRequestEscrowRelease, useSetEscrowStatus, useUpsertEscrow, type EscrowAccountRow } from "@/lib/hooks/use-escrow";
import { useMe } from "@/lib/hooks/use-me";
import { MoneyError, formatUSD, toCentsStrict, toDollars } from "@/lib/money";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";
function refusal(e: unknown): string {
  const m = (e as { message?: string })?.message ?? "Request failed";
  switch (m) {
    case "exceeds-balance": return "The request is more than the escrow balance.";
    case "release-pending": return "A release is already queued for the next statement.";
    case "no-account": return "Set up the escrow plan first.";
    default: return m;
  }
}

function PlanDialog({ driverId, existing, onClose }: { driverId: string; existing: EscrowAccountRow | null; onClose: () => void }) {
  const [target, setTarget] = React.useState(existing ? toDollars(existing.targetCents).toFixed(2) : "");
  const [per, setPer] = React.useState(existing ? toDollars(existing.perSettlementCents).toFixed(2) : "");
  const [notes, setNotes] = React.useState(existing?.notes ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const upsert = useUpsertEscrow(driverId, { onSuccess: () => { toast.success("Escrow plan saved"); onClose(); }, onError: (e) => setError(refusal(e)) });
  const submit = () => {
    setError(null);
    let body: { targetCents: number; perSettlementCents: number; notes: string };
    try { body = { targetCents: toCentsStrict(target), perSettlementCents: toCentsStrict(per), notes }; } catch (e) { setError(e instanceof MoneyError ? "Enter money in dollars, e.g. 2500.00" : String(e)); return; }
    const parsed = escrowUpsertSchema.safeParse(body);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    upsert.mutate(parsed.data);
  };
  return (
    <Modal title={existing ? "Edit escrow plan" : "Set up escrow"} open onCancel={onClose} width={480} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[<KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>, <KitButton key="s" onClick={submit} isLoading={upsert.isPending}>Save</KitButton>]}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">Each finalized statement withholds the per-statement amount until the balance reaches the target. The balance is the sum of those lines — it is never typed.</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1"><label htmlFor="escrow-target" className={LABEL}>Target ($)</label><Input id="escrow-target" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="2500.00" /></div>
          <div className="flex flex-col gap-1"><label htmlFor="escrow-per" className={LABEL}>Per statement ($)</label><Input id="escrow-per" inputMode="decimal" value={per} onChange={(e) => setPer(e.target.value)} placeholder="250.00" /></div>
        </div>
        <div className="flex flex-col gap-1"><label htmlFor="escrow-notes" className={LABEL}>Notes</label><Textarea id="escrow-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

function ReleaseDialog({ driverId, balanceCents, onClose }: { driverId: string; balanceCents: number; onClose: () => void }) {
  const [amount, setAmount] = React.useState(toDollars(balanceCents).toFixed(2));
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const request = useRequestEscrowRelease(driverId, { onSuccess: () => { toast.success("Release queued for the next statement"); onClose(); }, onError: (e) => setError(refusal(e)) });
  const submit = () => {
    setError(null);
    let amountCents: number;
    try { amountCents = toCentsStrict(amount); } catch { setError("Enter the amount in dollars."); return; }
    const parsed = escrowReleaseSchema.safeParse({ amountCents, reason });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    request.mutate(parsed.data);
  };
  return (
    <Modal title="Request an escrow release" open onCancel={onClose} width={480} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[<KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>, <KitButton key="s" onClick={submit} isLoading={request.isPending}>Queue release</KitButton>]}>
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">Paid on the next settlement as an earning line, up to the balance of {formatUSD(balanceCents)}. The refund window is a decision for the owner or counsel, not a default here.</p>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1"><label htmlFor="escrow-rel-amount" className={LABEL}>Amount ($)</label><Input id="escrow-rel-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div className="flex flex-col gap-1"><label htmlFor="escrow-rel-reason" className={LABEL}>Reason</label><Input id="escrow-rel-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Left the company 09/30" /></div>
        </div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

export function DriverEscrowCard({ driverId, fuelChargebackDefault }: { driverId: string; fuelChargebackDefault: boolean }) {
  const { data: me } = useMe();
  const query = useEscrow(driverId);
  const [editing, setEditing] = React.useState(false);
  const [releasing, setReleasing] = React.useState(false);
  const setStatus = useSetEscrowStatus(driverId, { onSuccess: () => toast.success("Escrow status updated"), onError: (e) => toast.error(refusal(e)) });
  const cancelRelease = useCancelEscrowRelease(driverId, { onSuccess: () => toast.success("Release withdrawn"), onError: (e) => toast.error(refusal(e)) });
  const updateDriver = useUpdateDriver({ onSuccess: () => toast.success("Fuel chargeback default saved") });
  const canManage = canManageEscrow(me?.role);
  if (query.isError) return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  if (query.isLoading || !query.data) return <BlockSkeleton className="h-32" />;
  const { account, balanceCents, contributedCents, releasedCents, ledger } = query.data;
  const status = account && isEscrowStatus(account.status) ? account.status : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">Escrow &amp; settlement defaults</h3>
        {canManage ? <Button variant="outline" size="sm" onClick={() => setEditing(true)}>{account ? "Edit plan" : "Set up escrow"}</Button> : null}
      </div>
      {account ? (
        <>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
            <div><dt className={LABEL}>Balance</dt><dd className="text-base font-semibold tabular-nums">{formatUSD(balanceCents)}</dd></div>
            <div><dt className={LABEL}>Target</dt><dd className="tabular-nums">{formatUSD(account.targetCents)}</dd></div>
            <div><dt className={LABEL}>Per statement</dt><dd className="tabular-nums">{formatUSD(account.perSettlementCents)}</dd></div>
            <div><dt className={LABEL}>Status</dt><dd>{status ? <Badge variant={status === "Active" ? "success" : "neutral"}>{ESCROW_STATUS_LABELS[status]}</Badge> : account.status}</dd></div>
          </dl>
          <p className="text-xs text-muted-foreground">Contributed {formatUSD(contributedCents)} · released {formatUSD(releasedCents)} across finalized statements. The balance is that sum, never a typed number.</p>
          {account.pendingReleaseCents > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/50 bg-warning/5 p-2 text-sm">
              <span>Release of {formatUSD(account.pendingReleaseCents)} queued for the next statement — {account.pendingReleaseReason}</span>
              {canManage ? <Button variant="ghost" size="sm" onClick={() => cancelRelease.mutate()} disabled={cancelRelease.isPending}>Withdraw</Button> : null}
            </div>
          ) : null}
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              {status === "Active" ? <Button variant="outline" size="sm" onClick={() => setStatus.mutate({ status: "Paused" })}>Pause contributions</Button> : null}
              {status !== "Active" ? <Button variant="outline" size="sm" onClick={() => setStatus.mutate({ status: "Active" })}>Resume contributions</Button> : null}
              {status !== "Closed" ? <Button variant="outline" size="sm" onClick={() => setStatus.mutate({ status: "Closed" })}>Close plan</Button> : null}
              {balanceCents > 0 && account.pendingReleaseCents === 0 ? <Button size="sm" onClick={() => setReleasing(true)}>Request release</Button> : null}
            </div>
          ) : null}
          {ledger.length > 0 ? (
            <ul className="divide-y divide-border rounded-md border border-border text-sm">
              {ledger.slice(0, 12).map((row) => (
                <li key={row.lineId} className="flex items-center justify-between gap-3 px-3 py-1.5">
                  <span className="min-w-0 truncate">{row.label} <span className="text-xs text-muted-foreground">· stmt {row.statementNumber ?? "draft"} · {formatDateUTC(row.periodEnd)} · {row.settlementStatus}</span></span>
                  <span className={`tabular-nums ${row.sourceType === "escrow-release" ? "text-foreground" : "text-destructive"}`}>{row.sourceType === "escrow-release" ? "+" : "−"}{formatUSD(row.amountCents)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">No escrow plan. Set one up to withhold a per-statement amount toward a target and refund it later through a statement.</p>
      )}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <div>
          <p className="text-sm font-medium">Charge fuel purchases back on settlements</p>
          <p className="text-xs text-muted-foreground">New fuel purchases naming this driver are flagged for deduction on the next statement. Each purchase can still be flagged or unflagged individually.</p>
        </div>
        <Switch checked={fuelChargebackDefault} disabled={!canManage || updateDriver.isPending} onCheckedChange={(v) => updateDriver.mutate({ id: driverId, fuelChargebackDefault: v === true })} aria-label="Charge fuel purchases back by default" />
      </div>
      {editing ? <PlanDialog driverId={driverId} existing={account} onClose={() => setEditing(false)} /> : null}
      {releasing ? <ReleaseDialog driverId={driverId} balanceCents={balanceCents} onClose={() => setReleasing(false)} /> : null}
    </div>
  );
}
