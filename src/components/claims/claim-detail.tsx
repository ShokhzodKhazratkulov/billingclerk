"use client";

/**
 * /claims/[id] — header, status + transition buttons, fields form, money
 * block, timeline, packet download; mounts the evidence section and the
 * cost ledger (spec §4.1). Transition buttons are DRAWN from
 * CLAIM_TRANSITIONS[status] filtered by the role mirror — the server
 * re-checks both the table and the role (C-2). Money is typed in dollars
 * and converted once at the route; `approvedAmountCents === null` renders
 * "Not adjudicated" (C-5). Every mutation carries the claim's `version`.
 */
import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/kit/dialog";
import { DownloadSimple } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { PageHeader } from "@/components/kit/page-header";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD, toDollars } from "@/lib/money";
import { CLAIM_TRANSITIONS, type ClaimStatus } from "@/lib/claims/claim-kinds";
import { canRequestTransition, canWriteClaims } from "@/lib/claims/claim-permissions";
import { NOT_ADJUDICATED_LABEL, adjudicationDisplay, claimHeadline, claimStatusLabel, claimStatusTone, claimTypeLabel, optionalCentsLabel } from "@/lib/claims/claim-view";
import type { ClaimDetail as ClaimDetailRow } from "@/lib/claims/claim-dto";
import { claimPacketUrl, useClaim, useTransitionClaim, useUpdateClaim } from "@/lib/hooks/use-claims";
import { useAccidents } from "@/lib/hooks/use-accidents";
import { useVersionedDraft } from "@/lib/hooks/use-versioned-draft";
import { useMe } from "@/lib/hooks/use-me";
import { ClaimEvidenceSection } from "./claim-evidence-section";
import { ClaimCostsTable } from "./claim-costs-table";

const stamp = (d: string | null) => (d ? new Date(d).toLocaleString() : "—");
const dollars = (cents: number | null) => (cents === null ? "" : toDollars(cents).toFixed(2));

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

export function ClaimDetail({ id }: { id: string }) {
  const query = useClaim(id);
  const { data: me } = useMe();
  if (query.isPending) return <div className="space-y-4"><BlockSkeleton className="h-24 w-full" /><BlockSkeleton className="h-64 w-full" /></div>;
  if (query.error) return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  const { claim, links, costs, evidence, netCostCents } = query.data;
  const editable = claim.status === "Open" || claim.status === "Submitted";
  const canWrite = canWriteClaims(me?.role);
  const targets = (CLAIM_TRANSITIONS[claim.status as ClaimStatus] ?? []).filter((to) => canRequestTransition(me?.role, to));
  const adjudication = adjudicationDisplay(claim.approvedAmountCents);

  return (
    <div className="space-y-6" data-testid="claim-detail">
      <PageHeader
        title={claim.claimNumber}
        description={claimHeadline({ ...claim, vin: claim.vehicle?.rawVin ?? null, loadNumber: claim.load?.loadNumber ?? null })}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={claimStatusTone(claim.status)}>{claimStatusLabel(claim.status)}</Badge>
            <Button href={claimPacketUrl(claim.id)} variant="outline" size="sm" download>
              <DownloadSimple weight="bold" /> Packet PDF
            </Button>
            <TransitionButtons claim={claim} targets={targets} />
          </div>
        }
      />
      {claim.voidedAt ? (
        <Card className="border-danger/40 bg-danger-bg p-3 text-sm text-danger">Voided {stamp(claim.voidedAt)} — {claim.voidReason}</Card>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="space-y-1.5 p-4">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Subject</h2>
          <Row label="Type" value={claimTypeLabel(claim.claimType)} />
          <Row label="Load" value={claim.load ? <Link className="hover:underline" href={`/dispatch?load=${encodeURIComponent(claim.load.id)}`}>{claim.load.loadNumber ?? claim.load.id}</Link> : "—"} />
          <Row label="Order" value={claim.order?.externalOrderId ?? "—"} />
          <Row label="VIN" value={<span className="font-mono text-xs">{claim.vehicle?.rawVin ?? "—"}</span>} />
          <Row label="Vehicle" value={claim.vehicle?.vehicleInfo ?? "—"} />
          <Row label="Inspection" value={claim.inspection ? <Link className="hover:underline" href={`/inspections/${encodeURIComponent(claim.inspection.id)}`}>{claim.inspection.status}</Link> : "—"} />
          <Row label="Driver" value={claim.driver?.name ?? "—"} />
          <Row label="Truck / trailer" value={`${claim.truck?.unitNumber ?? "—"} / ${claim.trailer?.unitNumber ?? "—"}`} />
          <Row label="Chargeable to" value={claim.customer?.name ?? "—"} />
          <Row label="Accident" value={claim.accident ? <Link className="font-medium hover:underline" href={`/safety/accidents?accident=${encodeURIComponent(claim.accident.id)}`}>{claim.accident.accidentNumber}</Link> : "—"} />
          <Row label="Filed by" value={claim.recordedByEmail ?? "—"} />
        </Card>
        <Card className="space-y-1.5 p-4" data-testid="claim-money">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Money</h2>
          <Row label="Claimed" value={<span className="tabular-nums">{formatUSD(claim.claimedAmountCents)}</span>} />
          {claim.claimedAmountCents === 0 && claim.accidentId ? <p className="text-xs text-muted-foreground">Claimed amount not yet entered.</p> : null}
          <Row label="Adjudicated" value={adjudication.kind === "amount" ? <span className="tabular-nums" data-testid="claim-adjudicated">{adjudication.label}</span> : <span className="text-muted-foreground" data-testid="claim-adjudicated">{NOT_ADJUDICATED_LABEL}</span>} />
          <Row label="Reserve" value={optionalCentsLabel(claim.reserveAmountCents)} />
          <Row label="Deductible" value={optionalCentsLabel(claim.deductibleCents)} />
          <Row label="Ledger net" value={<span className="tabular-nums">{netCostCents < 0 ? `-${formatUSD(-netCostCents)}` : formatUSD(netCostCents)}</span>} />
          <h2 className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Timeline</h2>
          <Row label="Reported" value={formatDateUTC(claim.reportedDate)} />
          <Row label="Incident" value={claim.incidentDate ? formatDateUTC(claim.incidentDate) : "—"} />
          <Row label="Submitted" value={stamp(claim.submittedAt)} />
          <Row label="Adjudicated" value={stamp(claim.adjudicatedAt)} />
          <Row label="Closed" value={stamp(claim.closedAt)} />
        </Card>
      </div>

      {canWrite && editable ? <FieldsForm claim={claim} /> : null}

      <ClaimEvidenceSection claim={claim} links={links} evidence={evidence} canWrite={canWrite && editable} />
      <ClaimCostsTable claim={claim} costs={costs} canWrite={canWrite && editable} />
    </div>
  );
}

function TransitionButtons({ claim, targets }: { claim: ClaimDetailRow; targets: readonly string[] }) {
  const transition = useTransitionClaim(claim.id);
  const [dialog, setDialog] = React.useState<{
    kind: "Approved" | "Voided";
    expectedVersion: number;
  } | null>(null);
  const [amount, setAmount] = React.useState("");
  const [reason, setReason] = React.useState("");
  const closeDialog = () => {
    setDialog(null);
    setAmount("");
    setReason("");
  };
  const run = (
    to: string,
    extra?: { approvedAmountCents?: string; reason?: string },
    expectedVersion = claim.version
  ) =>
    transition.mutate(
      { expectedVersion, to, ...extra },
      {
        onSuccess: () => {
          toast.success(`${claim.claimNumber} ${claimStatusLabel(to).toLowerCase()}`);
          closeDialog();
        },
      }
    );
  return (
    <>
      {targets.map((to) => (
        <Button key={to} size="sm" variant={to === "Voided" || to === "Denied" ? "outline" : "default"} isLoading={transition.isPending} onClick={() => (to === "Approved" || to === "Voided" ? setDialog({ kind: to, expectedVersion: claim.version }) : run(to))}>
          {to === "Submitted" ? "Submit" : to === "Approved" ? "Approve" : to === "Denied" ? "Deny" : to === "Closed" ? "Close" : to === "Voided" ? "Void" : `Reopen`}
        </Button>
      ))}
      <Dialog open={dialog !== null} onOpenChange={(o) => !o && closeDialog()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog?.kind === "Approved" ? "Approve claim" : "Void claim"}</DialogTitle>
            <DialogDescription>{dialog?.kind === "Approved" ? "The adjudicated amount, in dollars. Recorded with a fail-closed audit receipt." : "A void keeps the claim as history and frees its number. A reason is required."}</DialogDescription>
          </DialogHeader>
          {dialog?.kind === "Approved" ? (
            <div className="grid gap-1.5"><Label htmlFor="claim-approve-amount">Approved amount (USD)</Label><Input id="claim-approve-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1200.00" autoFocus /></div>
          ) : (
            <div className="grid gap-1.5"><Label htmlFor="claim-void-reason">Reason</Label><Textarea id="claim-void-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} autoFocus /></div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Cancel</Button>
            <Button isLoading={transition.isPending} disabled={dialog?.kind === "Approved" ? !amount.trim() : !reason.trim()} onClick={() => dialog && (dialog.kind === "Approved" ? run("Approved", { approvedAmountCents: amount }, dialog.expectedVersion) : run("Voided", { reason }, dialog.expectedVersion))}>
              {dialog?.kind === "Approved" ? "Approve" : "Void claim"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function FieldsForm({ claim }: { claim: ClaimDetailRow }) {
  const update = useUpdateClaim(claim.id);
  const accidents = useAccidents({
    loadId: claim.loadId,
    includeArchived: false,
    take: 100,
  });
  const serverForm = {
    description: claim.description ?? "",
    incidentDate: claim.incidentDate ? claim.incidentDate.slice(0, 10) : "",
    reportedDate: claim.reportedDate.slice(0, 10),
    claimedAmountCents: dollars(claim.claimedAmountCents),
    reserveAmountCents: dollars(claim.reserveAmountCents),
    deductibleCents: dollars(claim.deductibleCents),
    insurerName: claim.insurerName ?? "",
    policyNumber: claim.policyNumber ?? "",
    insurerClaimNumber: claim.insurerClaimNumber ?? "",
    adjusterName: claim.adjusterName ?? "",
    adjusterPhone: claim.adjusterPhone ?? "",
    adjusterEmail: claim.adjusterEmail ?? "",
    accidentId: claim.accidentId,
  };
  const draft = useVersionedDraft(claim.version, serverForm);
  const form = draft.value;
  type TextField = Exclude<keyof typeof form, "accidentId">;
  const set = (k: TextField) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    draft.edit((current) => ({ ...current, [k]: value }));
  };
  const save = () =>
    update.mutate(
      {
        expectedVersion: draft.expectedVersion,
        description: form.description.trim() || null,
        incidentDate: form.incidentDate || null,
        reportedDate: form.reportedDate || null,
        claimedAmountCents: form.claimedAmountCents,
        reserveAmountCents: form.reserveAmountCents,
        deductibleCents: form.deductibleCents,
        insurerName: form.insurerName.trim() || null,
        policyNumber: form.policyNumber.trim() || null,
        insurerClaimNumber: form.insurerClaimNumber.trim() || null,
        adjusterName: form.adjusterName.trim() || null,
        adjusterPhone: form.adjusterPhone.trim() || null,
        adjusterEmail: form.adjusterEmail.trim() || null,
        accidentId: form.accidentId,
      },
      {
        onSuccess: (data) => {
          toast.success("Claim saved");
          draft.accept(data.claim.version, form);
        },
      }
    );
  const fields: Array<[TextField, string, string?]> = [
    ["claimedAmountCents", "Claimed (USD)", "decimal"],
    ["reserveAmountCents", "Reserve (USD)", "decimal"],
    ["deductibleCents", "Deductible (USD)", "decimal"],
    ["incidentDate", "Incident date", "date"],
    ["reportedDate", "Reported date", "date"],
    ["insurerName", "Insurer"],
    ["policyNumber", "Policy #"],
    ["insurerClaimNumber", "Insurer claim #"],
    ["adjusterName", "Adjuster"],
    ["adjusterPhone", "Adjuster phone"],
    ["adjusterEmail", "Adjuster email"],
  ];
  const accidentOptions: Array<{ id: string; accidentNumber: string; occurredOn: string | null }> =
    (accidents.data?.items ?? [])
      .filter((row) => row.loadId === claim.loadId)
      .map((row) => ({
        id: row.id,
        accidentNumber: row.accidentNumber,
        occurredOn: row.occurredOn,
      }));
  const currentAccident = claim.accident;
  if (currentAccident && !accidentOptions.some((row) => row.id === currentAccident.id)) {
    accidentOptions.unshift({
      id: currentAccident.id,
      accidentNumber: currentAccident.accidentNumber,
      occurredOn: null,
    });
  }
  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Claim fields</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map(([key, label, kind]) => (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={`claim-field-${key}`}>{label}</Label>
            <Input id={`claim-field-${key}`} type={kind === "date" ? "date" : "text"} inputMode={kind === "decimal" ? "decimal" : undefined} value={form[key]} onChange={set(key)} />
          </div>
        ))}
      </div>
      <div className="grid max-w-md gap-1.5">
        <Label>Accident register entry</Label>
        <Select
          value={form.accidentId ?? "__none__"}
          onValueChange={(value) => draft.edit((current) => ({ ...current, accidentId: value === "__none__" ? null : value }))}
          disabled={accidents.isLoading || Boolean(accidents.error)}
        >
          <SelectTrigger aria-label="Accident register entry"><SelectValue placeholder="No accident attached" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__none__">No accident attached</SelectItem>
            {accidentOptions.map((row) => <SelectItem key={row.id} value={row.id}>{row.accidentNumber}{row.occurredOn ? ` · ${formatDateUTC(row.occurredOn)}` : ""}</SelectItem>)}
          </SelectContent>
        </Select>
        {accidents.error ? <p role="alert" className="text-xs text-danger">Couldn&apos;t load accident register entries. <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs font-medium underline" onClick={() => void accidents.refetch()}>Retry</Button></p> : null}
        <p className="text-xs text-muted-foreground">Pick the human ACC number; clearing this field detaches the claim.</p>
      </div>
      <div className="grid gap-1.5"><Label htmlFor="claim-field-description">Description</Label><Textarea id="claim-field-description" rows={3} value={form.description} onChange={set("description")} /></div>
      {update.error ? <p role="alert" className="text-sm text-danger">{update.error.message}</p> : null}
      <div className="flex justify-end"><Button onClick={save} isLoading={update.isPending} disabled={!draft.dirty}>Save claim</Button></div>
    </Card>
  );
}
