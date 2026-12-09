"use client";

/**
 * The cost ledger (spec §4.1): rows with the direction rendered as a SIGNED
 * column via the declared sign sets (isAddingDirection — never a label
 * guess, C-24), void-with-reason (never edit/delete), and the net through
 * netClaimCostCents. Frozen with the adjudication (D-7).
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { toast } from "@/components/kit/toast";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { CLAIM_COST_CATEGORIES, CLAIM_COST_CATEGORY_LABELS, CLAIM_COST_DIRECTION_LABELS, CLAIM_COST_DIRECTIONS } from "@/lib/claims/claim-kinds";
import type { ClaimCostRow, ClaimDetail } from "@/lib/claims/claim-dto";
import { costSignedCents, netClaimCostCents } from "@/lib/claims/claim-view";
import { useAddClaimCost, useVoidClaimCost } from "@/lib/hooks/use-claims";
import { useVersionedDraft } from "@/lib/hooks/use-versioned-draft";

const signed = (cents: number) => (cents < 0 ? `-${formatUSD(-cents)}` : formatUSD(cents));
const EMPTY_COST_FORM = {
  category: "Repair",
  direction: "Cost",
  amount: "",
  description: "",
  vendor: "",
  incurredOn: "",
};

export function ClaimCostsTable({ claim, costs, canWrite }: { claim: ClaimDetail; costs: ClaimCostRow[]; canWrite: boolean }) {
  const add = useAddClaimCost(claim.id);
  const voidCost = useVoidClaimCost(claim.id);
  const addDraft = useVersionedDraft(claim.version, EMPTY_COST_FORM);
  const form = addDraft.value;
  const [voidTarget, setVoidTarget] = React.useState<{
    costId: string;
    expectedVersion: number;
  } | null>(null);
  const [voidReason, setVoidReason] = React.useState("");
  const net = netClaimCostCents(costs);

  const submit = () =>
    add.mutate(
      { expectedVersion: addDraft.expectedVersion, category: form.category, direction: form.direction, amountCents: form.amount, description: form.description.trim(), vendor: form.vendor.trim() || null, incurredOn: form.incurredOn || null },
      { onSuccess: (data) => { toast.success("Cost recorded"); addDraft.accept(data.claim.version, EMPTY_COST_FORM); } }
    );

  return (
    <Card className="space-y-3 p-4" data-testid="claim-costs">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Cost ledger</h2>
        <span className="text-sm">Net cost to carrier <strong className="tabular-nums" data-testid="claim-net-cost">{signed(net)}</strong></span>
      </div>
      {costs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No ledger rows.</p>
      ) : (
        <ul className="divide-y rounded-md border text-sm">
          {costs.map((k) => {
            const voided = k.voidedAt !== null;
            return (
              <li key={k.id} className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${voided ? "text-muted-foreground line-through" : ""}`} title={voided ? `Voided: ${k.voidReason ?? ""}` : undefined}>
                <span>
                  {k.description}{k.vendor ? ` · ${k.vendor}` : ""}
                  <span className="ml-2 text-xs text-muted-foreground no-underline">{CLAIM_COST_CATEGORY_LABELS[k.category as keyof typeof CLAIM_COST_CATEGORY_LABELS] ?? k.category} · {k.incurredOn ? formatDateUTC(k.incurredOn) : "—"}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge variant={k.direction === "Recovery" ? "success" : "neutral"}>{CLAIM_COST_DIRECTION_LABELS[k.direction as keyof typeof CLAIM_COST_DIRECTION_LABELS] ?? k.direction}</Badge>
                  <span className="tabular-nums">{signed(costSignedCents(k))}</span>
                  {canWrite && !voided ? (
                    voidTarget?.costId === k.id ? (
                      <span className="flex items-center gap-1">
                        <Input aria-label="Void reason" placeholder="Reason" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} className="w-[160px]" />
                        <Button size="sm" variant="outline" disabled={!voidReason.trim()} isLoading={voidCost.isPending} onClick={() => voidCost.mutate({ expectedVersion: voidTarget.expectedVersion, costId: k.id, reason: voidReason.trim() }, { onSuccess: () => { toast.success("Cost voided"); setVoidTarget(null); setVoidReason(""); } })}>Confirm</Button>
                        <Button size="sm" variant="ghost" onClick={() => { setVoidTarget(null); setVoidReason(""); }}>Cancel</Button>
                      </span>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => { setVoidReason(""); setVoidTarget({ costId: k.id, expectedVersion: claim.version }); }}>Void</Button>
                    )
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {canWrite ? (
        <div className="grid gap-2 rounded-md border p-3 sm:grid-cols-6" data-testid="claim-cost-form">
          <div className="grid gap-1"><Label htmlFor="cost-category">Category</Label>
            <Select value={form.category} onValueChange={(v) => addDraft.edit((current) => ({ ...current, category: v }))}>
              <SelectTrigger id="cost-category" aria-label="Cost category"><SelectValue /></SelectTrigger>
              <SelectContent>{CLAIM_COST_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{CLAIM_COST_CATEGORY_LABELS[c]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-1"><Label htmlFor="cost-direction">Direction</Label>
            <Select value={form.direction} onValueChange={(v) => addDraft.edit((current) => ({ ...current, direction: v }))}>
              <SelectTrigger id="cost-direction" aria-label="Cost direction"><SelectValue /></SelectTrigger>
              <SelectContent>{CLAIM_COST_DIRECTIONS.map((d) => <SelectItem key={d} value={d}>{CLAIM_COST_DIRECTION_LABELS[d]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-1"><Label htmlFor="cost-amount">Amount (USD)</Label><Input id="cost-amount" inputMode="decimal" placeholder="1500.00" value={form.amount} onChange={(e) => { const value = e.target.value; addDraft.edit((current) => ({ ...current, amount: value })); }} /></div>
          <div className="grid gap-1 sm:col-span-2"><Label htmlFor="cost-description">Description</Label><Input id="cost-description" value={form.description} onChange={(e) => { const value = e.target.value; addDraft.edit((current) => ({ ...current, description: value })); }} /></div>
          <div className="grid gap-1"><Label htmlFor="cost-vendor">Vendor</Label><Input id="cost-vendor" value={form.vendor} onChange={(e) => { const value = e.target.value; addDraft.edit((current) => ({ ...current, vendor: value })); }} /></div>
          <div className="grid gap-1"><Label htmlFor="cost-incurred">Incurred on</Label><Input id="cost-incurred" type="date" value={form.incurredOn} onChange={(e) => { const value = e.target.value; addDraft.edit((current) => ({ ...current, incurredOn: value })); }} /></div>
          <div className="flex items-end sm:col-span-5 sm:justify-end"><Button size="sm" onClick={submit} isLoading={add.isPending} disabled={!addDraft.dirty || !form.amount.trim() || !form.description.trim()}>Add cost</Button></div>
        </div>
      ) : null}
    </Card>
  );
}
