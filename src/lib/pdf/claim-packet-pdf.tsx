import "server-only";
import * as React from "react";
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { DAMAGE_CODES, type FrameViewValue, type InspectionPhase } from "@/lib/inspection-shared";
import { FRAME_VIEWS } from "@/lib/inspection-body-area";
import { NOT_ADJUDICATED_LABEL, adjudicationDisplay, claimStatusLabel, claimTypeLabel, costSignedCents, optionalCentsLabel } from "@/lib/claims/claim-view";
import { CLAIM_COST_CATEGORY_LABELS, CLAIM_COST_DIRECTION_LABELS } from "@/lib/claims/claim-kinds";
import type { ClaimPacketVM } from "@/lib/claims/claim-packet-read";
import { ClaimPacketFrame, type PacketMark } from "./claim-packet-frame";

/**
 * The chargeback packet PDF (spec §4.1). Mirrors invoice-pdf.tsx: a text
 * document over an already-assembled VM — every amount is integer cents
 * rendered through formatUSD, every date through formatDateUTC, nothing
 * re-derived here. Money rules: `approvedAmountCents === null` prints the
 * words "Not adjudicated" (C-5); the ledger net comes from the VM (Σ adds −
 * Σ subtracts over non-void rows via the declared sign sets).
 *
 * Evidence: the marked frame per view with the BOL legend (circle = pickup,
 * rounded square = delivery; origin marks dimmed so an adjuster sees
 * pre-existing damage beside the delivery exception — C-18/§12.3), then per
 * linked mark the FILED-ON snapshot ("filed as S · Delivery") with the live
 * code beside it when it drifted (C-30), photo strips, signatures.
 */
const DASH = "—";
const fmtDate = (d: string | null) => (d ? formatDateUTC(d) : DASH);
const fmtStamp = (d: string | null) => (d ? new Date(d).toISOString().replace("T", " ").slice(0, 16) + " UTC" : DASH);

const s = StyleSheet.create({
  page: { paddingVertical: 36, paddingHorizontal: 40, fontSize: 9.5, color: "#1a1a1a", fontFamily: "Helvetica" },
  header: { flexDirection: "row", justifyContent: "space-between", borderBottomWidth: 1, borderBottomColor: "#d4d4d4", paddingBottom: 12 },
  title: { fontSize: 16, fontFamily: "Helvetica-Bold", letterSpacing: 0.5 },
  h2: { fontSize: 8, fontFamily: "Helvetica-Bold", letterSpacing: 0.5, textTransform: "uppercase", color: "#6b7280", marginBottom: 3, marginTop: 12 },
  muted: { color: "#6b7280" },
  row: { flexDirection: "row", justifyContent: "space-between", marginBottom: 1.5 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  cell: { width: "48%" },
  badge: { borderWidth: 1, borderColor: "#d4d4d4", borderRadius: 3, paddingVertical: 2, paddingHorizontal: 6, fontSize: 8, alignSelf: "flex-start", marginTop: 3 },
  tableHead: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: "#d4d4d4", paddingBottom: 4, marginTop: 4 },
  tr: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#e5e7eb", paddingVertical: 3 },
  th: { fontSize: 7.5, fontFamily: "Helvetica-Bold", textTransform: "uppercase", color: "#6b7280" },
  c1: { flex: 2.2 },
  c2: { flex: 1.4 },
  c3: { flex: 1 },
  cAmt: { flex: 1.2, textAlign: "right" },
  total: { flexDirection: "row", justifyContent: "flex-end", paddingTop: 6 },
  totalLabel: { fontFamily: "Helvetica-Bold", marginRight: 12 },
  frames: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 4 },
  frameCap: { fontSize: 7.5, textAlign: "center", color: "#6b7280", marginTop: 2, textTransform: "uppercase" },
  photos: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 4 },
  photo: { width: 118, height: 88, objectFit: "cover", borderWidth: 0.5, borderColor: "#d4d4d4" },
  photoBox: { width: 118 },
  photoCap: { fontSize: 7, color: "#6b7280", marginTop: 1 },
  sig: { width: 150, height: 50, objectFit: "contain", borderWidth: 0.5, borderColor: "#d4d4d4" },
  void: { borderWidth: 1, borderColor: "#b91c1c", color: "#b91c1c", padding: 6, marginTop: 8 },
});

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <View style={s.row}>
      <Text style={s.muted}>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

function marksForView(vm: ClaimPacketVM, view: FrameViewValue): PacketMark[] {
  if (!vm.evidence) return [];
  const linked = new Set(vm.links.map((l) => l.damageId));
  const counters: Record<InspectionPhase, number> = { Pickup: 0, Delivery: 0 };
  const out: PacketMark[] = [];
  for (const d of vm.evidence.damages) {
    counters[d.phase] += 1;
    if (d.view !== view || d.x == null || d.y == null) continue;
    // Origin (Pickup) marks are dimmed unless the claim cites them (C-18).
    out.push({ id: d.id, x: d.x, y: d.y, n: counters[d.phase], phase: d.phase, dimmed: d.phase === "Pickup" && !linked.has(d.id) });
  }
  return out;
}

function EvidenceSection({ vm }: { vm: ClaimPacketVM }) {
  const ev = vm.evidence;
  const art = vm.frameArt;
  if (!ev || !art) {
    return (
      <View>
        <Text style={s.h2}>Evidence</Text>
        <Text style={s.muted}>This claim cites no signed inspection.</Text>
      </View>
    );
  }
  const viewsWithMarks = new Set(ev.damages.map((d) => d.view).filter(Boolean));
  const views = FRAME_VIEWS.filter((v) => v.value === "left" || v.value === "right" || viewsWithMarks.has(v.value));
  const liveById = new Map(ev.damages.map((d) => [d.id, d]));
  return (
    <View>
      <Text style={s.h2}>Evidence — condition marks (BOL {ev.id.slice(0, 8)})</Text>
      <View style={s.frames}>
        {views.map(({ value, label }) => {
          const artView = value === "right" ? "left" : value;
          const png = art.png[artView];
          if (!png) return null;
          return (
            <View key={value} style={{ width: 240 }}>
              <ClaimPacketFrame bodyType={art.bodyType} view={value} pngDataUri={png} marks={marksForView(vm, value)} renderWidth={240} />
              <Text style={s.frameCap}>{label}</Text>
            </View>
          );
        })}
      </View>
      <Text style={[s.muted, { fontSize: 7.5, marginTop: 3 }]}>
        Circles = pickup (origin) marks, dimmed when not cited · rounded squares = delivery marks ·{" "}
        {art.recognized ? `${art.bodyType} silhouette (matched "${art.matched}")` : "schematic sedan silhouette — vehicle body not recognized, not to scale"}
      </Text>

      <Text style={s.h2}>Cited marks (filed-on snapshot)</Text>
      <View style={s.tableHead}>
        <Text style={[s.th, s.c1]}>Mark · filed as</Text>
        <Text style={[s.th, s.c2]}>Now</Text>
        <Text style={[s.th, s.c3]}>Vendor</Text>
        <Text style={[s.th, s.cAmt]}>Estimate</Text>
      </View>
      {vm.links.map((l) => {
        const live = liveById.get(l.damageId);
        const drifted = live && (live.code !== l.damageCodeSnapshot || live.phase !== l.phase);
        return (
          <View key={l.id} style={s.tr}>
            <Text style={s.c1}>
              {l.damageCodeSnapshot} — {(DAMAGE_CODES as Record<string, string>)[l.damageCodeSnapshot] ?? l.damageCodeSnapshot} · {l.phase}
              {live?.area ? ` · ${live.area}` : ""}
            </Text>
            <Text style={s.c2}>{drifted ? `now: ${live!.code} · ${live!.phase}` : "unchanged"}</Text>
            <Text style={s.c3}>{l.repairVendor ?? DASH}</Text>
            <Text style={s.cAmt}>{optionalCentsLabel(l.estimateCents)}{l.hasRepairInvoice ? " (invoice on file)" : ""}</Text>
          </View>
        );
      })}
      {vm.links.length === 0 ? <Text style={s.muted}>No marks cited.</Text> : null}

      <View style={s.grid}>
        {(["Pickup", "Delivery"] as const).map((phase) => {
          const p = phase === "Pickup" ? ev.pickup : ev.delivery;
          return (
            <View key={phase} style={s.cell}>
              <Text style={s.h2}>{phase} capture</Text>
              <Line label="Signed" value={fmtStamp(p.signedAt)} />
              <Line label="GPS" value={p.lat != null && p.lng != null ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : DASH} />
              <Line label="Fix time / accuracy" value={`${fmtStamp(p.locationAt)}${p.locationAccuracyM != null ? ` · ±${Math.round(p.locationAccuracyM)} m` : ""}`} />
              <Line label="Conditions" value={p.conditions.length ? p.conditions.join(", ") : "none recorded"} />
              <Line label="Clean claim" value={p.conditionNoDamageAt ? fmtStamp(p.conditionNoDamageAt) : "not recorded"} />
            </View>
          );
        })}
      </View>

      <Text style={s.h2}>Photos of cited marks</Text>
      {vm.photos.length === 0 ? (
        <Text style={s.muted}>No photos available for the cited marks{vm.photos.length === 0 && ev.photos.length > 0 ? " (storage not configured in this environment)" : ""}.</Text>
      ) : (
        <View style={s.photos}>
          {vm.photos.map((p) => (
            <View key={p.id} style={s.photoBox}>
              {p.dataUri ? (
                // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image (statement-pdf.tsx precedent)
                <Image src={p.dataUri} style={s.photo} />
              ) : (
                <View style={[s.photo, { justifyContent: "center" }]}><Text style={[s.photoCap, { textAlign: "center" }]}>photo unavailable</Text></View>
              )}
              <Text style={s.photoCap}>
                {p.phase}{p.angle ? ` · ${p.angle}` : ""}{p.damageId ? " · close-up" : ""} · {fmtStamp(p.createdAt)}
              </Text>
            </View>
          ))}
        </View>
      )}

      <Text style={s.h2}>Signatures</Text>
      <View style={s.grid}>
        {([
          ["Consignor", ev.signatures.consignor, vm.signatures.consignor],
          ["Driver (pickup)", ev.signatures.pickupDriver, vm.signatures.pickupDriver],
          ["Consignee", ev.signatures.consignee, vm.signatures.consignee],
        ] as const).map(([label, present, uri]) => (
          <View key={label} style={{ width: "31%" }}>
            <Text style={s.muted}>{label}: {present ? "signed" : "not signed"}</Text>
            {uri ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image (statement-pdf.tsx precedent)
              <Image src={uri} style={s.sig} />
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

export function ClaimPacketDocument({ vm }: { vm: ClaimPacketVM }) {
  const c = vm.claim;
  const adjudication = adjudicationDisplay(c.approvedAmountCents);
  const liveCosts = vm.costs.filter((k) => k.voidedAt === null);
  return (
    <Document title={`${c.claimNumber} claim packet`} author="Haulspan Command">
      <Page size="LETTER" style={s.page}>
        <View style={s.header}>
          <View>
            <Text style={s.title}>Claim packet · {c.claimNumber}</Text>
            <Text style={s.muted}>{claimTypeLabel(c.claimType)} · generated {fmtStamp(vm.generatedAt)}</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.badge}>{claimStatusLabel(c.status)}</Text>
            <Text style={s.muted}>Reported {fmtDate(c.reportedDate)} · Incident {fmtDate(c.incidentDate)}</Text>
          </View>
        </View>

        <View style={s.grid}>
          <View style={s.cell}>
            <Text style={s.h2}>Subject</Text>
            <Line label="Load" value={c.load ? `${c.load.loadNumber ?? c.load.id} · ${c.load.origin} -> ${c.load.destination}` : DASH} />
            <Line label="Order" value={c.order?.externalOrderId ?? c.order?.id ?? DASH} />
            <Line label="VIN" value={c.vehicle?.rawVin ?? DASH} />
            <Line label="Vehicle" value={c.vehicle?.vehicleInfo ?? DASH} />
            <Line label="Driver" value={c.driver?.name ?? DASH} />
            <Line label="Truck / trailer" value={`${c.truck?.unitNumber ?? DASH} / ${c.trailer?.unitNumber ?? DASH}`} />
            <Line label="Chargeable to" value={c.customer?.name ?? DASH} />
            <Line label="Filed by" value={c.recordedByEmail ?? DASH} />
          </View>
          <View style={s.cell}>
            <Text style={s.h2}>Money</Text>
            <Line label="Claimed" value={formatUSD(c.claimedAmountCents)} />
            <Line label="Adjudicated" value={adjudication.kind === "amount" ? adjudication.label : NOT_ADJUDICATED_LABEL} />
            <Line label="Reserve" value={optionalCentsLabel(c.reserveAmountCents)} />
            <Line label="Deductible" value={optionalCentsLabel(c.deductibleCents)} />
            <Text style={s.h2}>Insurer / adjuster</Text>
            <Line label="Insurer" value={c.insurerName ?? DASH} />
            <Line label="Policy / claim #" value={`${c.policyNumber ?? DASH} / ${c.insurerClaimNumber ?? DASH}`} />
            <Line label="Adjuster" value={c.adjusterName ?? DASH} />
            <Line label="Phone / email" value={`${c.adjusterPhone ?? DASH} / ${c.adjusterEmail ?? DASH}`} />
          </View>
        </View>
        {c.description ? (
          <View>
            <Text style={s.h2}>Description</Text>
            <Text>{c.description}</Text>
          </View>
        ) : null}
        <View>
          <Text style={s.h2}>Timeline</Text>
          <Line label="Submitted" value={fmtStamp(c.submittedAt)} />
          <Line label="Adjudicated" value={fmtStamp(c.adjudicatedAt)} />
          <Line label="Closed" value={fmtStamp(c.closedAt)} />
        </View>
        {c.voidedAt ? (
          <View style={s.void}>
            <Text>VOIDED {fmtStamp(c.voidedAt)} — {c.voidReason ?? DASH}</Text>
          </View>
        ) : null}

        <EvidenceSection vm={vm} />

        <Text style={s.h2}>Cost ledger (non-void rows)</Text>
        <View style={s.tableHead}>
          <Text style={[s.th, s.c1]}>Description</Text>
          <Text style={[s.th, s.c2]}>Category · direction</Text>
          <Text style={[s.th, s.c3]}>Incurred</Text>
          <Text style={[s.th, s.cAmt]}>Signed amount</Text>
        </View>
        {liveCosts.map((k) => (
          <View key={k.id} style={s.tr}>
            <Text style={s.c1}>{k.description}{k.vendor ? ` · ${k.vendor}` : ""}</Text>
            <Text style={s.c2}>{CLAIM_COST_CATEGORY_LABELS[k.category as keyof typeof CLAIM_COST_CATEGORY_LABELS] ?? k.category} · {CLAIM_COST_DIRECTION_LABELS[k.direction as keyof typeof CLAIM_COST_DIRECTION_LABELS] ?? k.direction}</Text>
            <Text style={s.c3}>{fmtDate(k.incurredOn)}</Text>
            <Text style={s.cAmt}>{costSignedCents(k) < 0 ? `-${formatUSD(-costSignedCents(k))}` : formatUSD(costSignedCents(k))}</Text>
          </View>
        ))}
        {liveCosts.length === 0 ? <Text style={s.muted}>No ledger rows.</Text> : null}
        <View style={s.total}>
          <Text style={s.totalLabel}>Net cost to carrier</Text>
          <Text style={{ fontFamily: "Helvetica-Bold" }}>{vm.netCostCents < 0 ? `-${formatUSD(-vm.netCostCents)}` : formatUSD(vm.netCostCents)}</Text>
        </View>
        <Text style={[s.muted, { fontSize: 7, marginTop: 14 }]}>
          This packet is generated from the filed claim, the signed bill of lading and the carrier&apos;s own cost ledger. Adjudication amounts are the broker/insurer&apos;s answer and are never derived from the ledger.
        </Text>
      </Page>
    </Document>
  );
}

export function renderClaimPacketPdf(vm: ClaimPacketVM): Promise<Buffer> {
  return renderToBuffer(<ClaimPacketDocument vm={vm} />);
}
