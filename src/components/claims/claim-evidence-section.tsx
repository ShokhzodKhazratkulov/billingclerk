"use client";

/**
 * The ASSESS surface (C-18, spec §4.1/§4.5/§12.3): both phases' marks drawn
 * on the EXISTING DOM VehicleFrame/DamageMarker; every mark on a SIGNED
 * phase is selectable — Pickup marks carry the dimmed origin style but
 * remain selectable (R1-F7) — so the reviewer always sees pre-existing
 * damage beside the delivery exception. Which marks are selectable is
 * decided ONCE in claim-evidence-view.ts and re-derived server-side by
 * linkDamages (C-17; the parity test keeps them in step). Linked marks list
 * the C-30 filed-on snapshot with the live code beside it when drifted,
 * estimate/vendor inline edit, and the repair-invoice upload/link.
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { toast } from "@/components/kit/toast";
import { formatUSD } from "@/lib/money";
import { DAMAGE_CODES, type InspectionVM } from "@/lib/inspection-shared";
import { buildClaimEvidenceView, type DamageChoice } from "@/lib/claims/claim-evidence-view";
import type { ClaimDetail, ClaimLinkRow } from "@/lib/claims/claim-dto";
import { DamageMarker, FRAME_VIEWS, VehicleFrame, frameDims, recognizeFrameBodyType, type FrameView } from "@/lib/vehicle-frames";
import { claimInvoiceUrl, useLinkDamages, useUnlinkDamage, useUpdateLinkDetails, useUploadRepairInvoice } from "@/lib/hooks/use-claims";
import { useVersionedDraft } from "@/lib/hooks/use-versioned-draft";

const codeLabel = (code: string) => `${code} — ${(DAMAGE_CODES as Record<string, string>)[code] ?? code}`;
const EMPTY_SELECTION: string[] = [];

export function ClaimEvidenceSection({ claim, links, evidence, canWrite }: { claim: ClaimDetail; links: ClaimLinkRow[]; evidence: InspectionVM | null; canWrite: boolean }) {
  const link = useLinkDamages(claim.id);
  const unlink = useUnlinkDamage(claim.id);
  const selection = useVersionedDraft(claim.version, EMPTY_SELECTION);
  const selected = selection.value;

  if (!claim.inspectionId) {
    return <Card className="p-4 text-sm text-muted-foreground" data-testid="claim-evidence">This claim cites no inspection, so no condition marks can be linked as evidence.</Card>;
  }
  if (!evidence) {
    return <Card className="p-4 text-sm text-muted-foreground" data-testid="claim-evidence">The cited inspection is not signed yet (or was voided) — its marks become linkable once a phase is signed.</Card>;
  }
  const view = buildClaimEvidenceView({ damages: evidence.damages, pickupSignedAt: evidence.pickup.signedAt, deliverySignedAt: evidence.delivery.signedAt, linkedDamageIds: links.map((l) => l.damageId) });
  const recognition = recognizeFrameBodyType(evidence.load.vehicleType, evidence.load.vehicleInfo);
  const linkedIds = new Set(links.map((l) => l.damageId));
  const viewsWithMarks = new Set(evidence.damages.map((d) => d.view).filter(Boolean));
  const views = FRAME_VIEWS.filter((v) => v.value === "left" || v.value === "right" || viewsWithMarks.has(v.value));
  const byPhase = (phase: "Pickup" | "Delivery", viewValue: FrameView) => (phase === "Pickup" ? view.originMarks : view.deliveryMarks).filter((m) => m.view === viewValue && m.x != null && m.y != null);
  const liveById = new Map(evidence.damages.map((d) => [d.id, d]));

  const submitLinks = () =>
    link.mutate(
      {
        expectedVersion: selection.expectedVersion,
        damageIds: selected,
      },
      {
        onSuccess: (data) => {
          toast.success(`${selected.length} mark${selected.length === 1 ? "" : "s"} linked`);
          selection.accept(data.claim.version, EMPTY_SELECTION);
        },
      }
    );

  const choiceRow = (c: DamageChoice) => {
    const reason = view.reasonsUnselectable[c.id];
    const checked = selected.includes(c.id);
    return (
      <li key={c.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm">
        <Checkbox
          id={`claim-mark-${c.id}`}
          checked={checked}
          disabled={!canWrite || Boolean(reason)}
          onCheckedChange={(v) => {
            const next = v === true
              ? [...selected, c.id]
              : selected.filter((x) => x !== c.id);
            if (next.length === 0) selection.reset();
            else selection.edit(() => next);
          }}
          className={c.phase === "Pickup" ? "text-muted-foreground" : ""}
        >
          <span data-testid={`claim-mark-${c.phase}-${c.n}`}>
            {c.phase} #{c.n} · {codeLabel(c.code)}{c.area ? ` · ${c.area}` : ""}
          </span>
        </Checkbox>
        {reason === "already-linked" ? <Badge variant="success">Linked</Badge> : reason === "phase-unsigned" ? <Badge variant="neutral">Phase unsigned</Badge> : c.phase === "Pickup" ? <Badge variant="outline">Origin</Badge> : null}
      </li>
    );
  };

  return (
    <Card className="space-y-4 p-4" data-testid="claim-evidence">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Evidence — condition marks</h2>
          <p className="text-xs text-muted-foreground">
            Circles = pickup (origin) marks, dimmed until cited · squares = delivery marks ·{" "}
            {recognition.recognized ? `${recognition.bodyType} silhouette` : "schematic sedan silhouette (body not recognized)"}
          </p>
        </div>
        {canWrite ? <Button size="sm" onClick={submitLinks} disabled={selected.length === 0} isLoading={link.isPending}>Link {selected.length || ""} selected</Button> : null}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {views.map(({ value, label }) => {
          const dims = frameDims(recognition.bodyType, value);
          return (
            <figure key={value}>
              <VehicleFrame bodyType={recognition.bodyType} view={value} className="w-full text-foreground">
                {byPhase("Pickup", value).map((m) => <DamageMarker key={m.id} x={m.x as number} y={m.y as number} n={m.n} phase="Pickup" dimmed={!linkedIds.has(m.id)} width={dims.w} height={dims.h} />)}
                {byPhase("Delivery", value).map((m) => <DamageMarker key={m.id} x={m.x as number} y={m.y as number} n={m.n} phase="Delivery" width={dims.w} height={dims.h} />)}
              </VehicleFrame>
              <figcaption className="mt-0.5 text-center text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</figcaption>
            </figure>
          );
        })}
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <h3 className="mb-1 text-xs font-medium text-muted-foreground">Origin marks (pickup)</h3>
          <ul className="space-y-1">{view.originMarks.length ? view.originMarks.map(choiceRow) : <li className="text-sm text-muted-foreground">None recorded.</li>}</ul>
        </div>
        <div>
          <h3 className="mb-1 text-xs font-medium text-muted-foreground">Delivery marks</h3>
          <ul className="space-y-1">{view.deliveryMarks.length ? view.deliveryMarks.map(choiceRow) : <li className="text-sm text-muted-foreground">None recorded.</li>}</ul>
        </div>
      </div>
      <div>
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">Linked marks ({links.length})</h3>
        {links.length === 0 ? (
          <p className="text-sm text-muted-foreground">No marks linked yet.</p>
        ) : (
          <ul className="space-y-2">
            {links.map((l) => {
              const live = liveById.get(l.damageId);
              const drifted = live && (live.code !== l.damageCodeSnapshot || live.phase !== l.phase);
              return (
                <li key={l.id} className="rounded-md border p-3 text-sm" data-testid="claim-linked-mark">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Filed as <strong>{codeLabel(l.damageCodeSnapshot)} · {l.phase}</strong>
                      {drifted ? <span className="ml-2 text-warning">now: {live!.code} · {live!.phase}</span> : null}
                      {live?.area ? <span className="ml-2 text-muted-foreground">{live.area}</span> : null}
                    </span>
                    {canWrite ? (
                      <Button size="sm" variant="ghost" isLoading={unlink.isPending} onClick={() => unlink.mutate({ expectedVersion: claim.version, damageId: l.damageId }, { onSuccess: () => toast.success("Mark unlinked") })}>
                        Unlink
                      </Button>
                    ) : null}
                  </div>
                  <LinkDetails claim={claim} link={l} canWrite={canWrite} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}

function LinkDetails({ claim, link, canWrite }: { claim: ClaimDetail; link: ClaimLinkRow; canWrite: boolean }) {
  const detail = useUpdateLinkDetails(claim.id);
  const upload = useUploadRepairInvoice(claim.id);
  const serverDetail = {
    estimate: link.estimateCents === null ? "" : (link.estimateCents / 100).toFixed(2),
    vendor: link.repairVendor ?? "",
  };
  const draft = useVersionedDraft(claim.version, serverDetail);
  const { estimate, vendor } = draft.value;
  const fileRef = React.useRef<HTMLInputElement | null>(null);
  const uploadVersionRef = React.useRef<number | null>(null);
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2 text-xs">
      {canWrite ? (
        <>
          <div className="grid gap-1">
            <Label htmlFor={`link-estimate-${link.id}`} className="text-muted-foreground">Estimate (USD)</Label>
            <Input id={`link-estimate-${link.id}`} inputMode="decimal" value={estimate} onChange={(e) => { const value = e.target.value; draft.edit((current) => ({ ...current, estimate: value })); }} className="w-[120px]" />
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`link-vendor-${link.id}`} className="text-muted-foreground">Repair vendor</Label>
            <Input id={`link-vendor-${link.id}`} value={vendor} onChange={(e) => { const value = e.target.value; draft.edit((current) => ({ ...current, vendor: value })); }} className="w-[180px]" />
          </div>
          <Button size="sm" variant="outline" isLoading={detail.isPending} disabled={!draft.dirty} onClick={() => detail.mutate({ expectedVersion: draft.expectedVersion, damageId: link.damageId, estimateCents: estimate, repairVendor: vendor.trim() || null }, { onSuccess: (data) => { toast.success("Estimate saved"); draft.accept(data.claim.version, { estimate, vendor }); } })}>
            Save
          </Button>
          <input ref={fileRef} type="file" accept="application/pdf,image/png,image/jpeg,image/webp,image/heic" className="hidden" aria-label="Repair invoice file" onChange={(e) => { const f = e.target.files?.[0]; const expectedVersion = uploadVersionRef.current ?? claim.version; uploadVersionRef.current = null; if (f) upload.mutate({ expectedVersion, damageId: link.damageId, file: f }, { onSuccess: () => toast.success("Invoice attached") }); e.target.value = ""; }} />
          <Button size="sm" variant="outline" isLoading={upload.isPending} onClick={() => { uploadVersionRef.current = claim.version; fileRef.current?.click(); }}>Attach invoice</Button>
        </>
      ) : (
        <span className="text-muted-foreground">Estimate {link.estimateCents === null ? "—" : formatUSD(link.estimateCents)}{link.repairVendor ? ` · ${link.repairVendor}` : ""}</span>
      )}
      {link.hasRepairInvoice ? <a className="text-primary hover:underline" href={claimInvoiceUrl(claim.id, link.damageId)} target="_blank" rel="noreferrer">Invoice</a> : null}
    </div>
  );
}
