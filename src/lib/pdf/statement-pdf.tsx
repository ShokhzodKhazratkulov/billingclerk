/**
 * Server-side driver-statement PDF renderer (Phase 1a delivery gap). Turns the
 * EXISTING StatementVM (src/lib/statement.ts — the one built by the web print
 * view, whose payout is the computePayable truth) into a PDF Buffer via
 * @react-pdf/renderer, so a follow-up PR can auto-email the settlement statement
 * to the driver as an attachment.
 *
 * Text-only mirror of the on-screen statement (components/statement-document.tsx):
 * three-column header (driver / company / YTD) → meta strip → money summary rail
 * → Trip cards → Direct Loads → Other Deductions → Recurring Deductions.
 * It CONSUMES the VM as-is — every amount is already integer cents rendered
 * through formatUSD (money.ts) and every date is a "YYYY-MM-DD" string rendered
 * through formatDateUTC. This module re-derives NO money and NO dates.
 *
 * SERVER-ONLY: @react-pdf/renderer's renderToBuffer pulls in Node built-ins, and
 * this must never be dragged into a client bundle (defect class C-8). `import
 * "server-only"` makes a client import fail the build immediately.
 */
import "server-only";
import * as React from "react";
import {
  Document,
  Page,
  View,
  Text,
  Image,
  StyleSheet,
  renderToBuffer,
} from "@react-pdf/renderer";

import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import { loadsFooterTotals, type StatementVM } from "@/lib/statement";
import { captureError } from "@/lib/observe";
import { StatementTripPdfSection } from "@/lib/pdf/statement-trip-pdf-section";

const DASH = "—";

const DATE_OPTS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
};

const styles = StyleSheet.create({
  page: {
    paddingVertical: 40,
    paddingHorizontal: 44,
    fontSize: 9,
    color: "#1a1a1a",
    fontFamily: "Helvetica",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingBottom: 16,
  },
  headerCol: { flex: 1 },
  headerColCenter: { flex: 1, alignItems: "center" },
  companyIdentity: { flexDirection: "row", alignItems: "flex-start", justifyContent: "center" },
  logo: { width: 34, height: 34, objectFit: "contain", marginRight: 7 },
  companyText: { alignItems: "center" },
  headerColRight: { flex: 1, alignItems: "flex-end" },
  name: { fontSize: 11, fontFamily: "Helvetica-Bold" },
  line: { fontSize: 9, lineHeight: 1.4 },
  muted: { color: "#6b7280" },
  truckBadge: {
    marginTop: 3,
    borderWidth: 1,
    borderColor: "#d4d4d4",
    borderRadius: 3,
    paddingVertical: 2,
    paddingHorizontal: 6,
    fontSize: 8,
    alignSelf: "flex-start",
  },
  ytdLabel: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    marginBottom: 2,
  },
  ytdRow: { flexDirection: "row", justifyContent: "space-between", minWidth: 130 },
  metaStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingVertical: 14,
  },
  metaItem: { width: "16.666%", paddingRight: 6 },
  metaLabel: {
    fontSize: 7,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    marginBottom: 2,
  },
  metaValue: { fontSize: 9, fontFamily: "Helvetica-Bold" },
  summary: {
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingVertical: 14,
    alignItems: "flex-end",
  },
  summaryInner: { width: 240 },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 2,
  },
  summaryRowTotal: {
    flexDirection: "row",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: "#d4d4d4",
    marginTop: 3,
    paddingTop: 6,
  },
  summaryLabel: { fontSize: 9, color: "#6b7280" },
  summaryValue: { fontSize: 9 },
  totalLabel: { fontSize: 10, fontFamily: "Helvetica-Bold" },
  totalValue: { fontSize: 11, fontFamily: "Helvetica-Bold" },
  danger: { color: "#b91c1c" },
  section: { paddingVertical: 14 },
  sectionTitle: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    marginBottom: 6,
  },
  tableHeaderRow: {
    flexDirection: "row",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#d4d4d4",
    backgroundColor: "#f5f5f5",
    paddingVertical: 5,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingVertical: 6,
  },
  tableFootRow: {
    flexDirection: "row",
    borderTopWidth: 1.5,
    borderTopColor: "#9ca3af",
    paddingVertical: 6,
  },
  th: {
    fontSize: 7,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    paddingHorizontal: 4,
  },
  td: { fontSize: 9, paddingHorizontal: 4 },
  bold: { fontFamily: "Helvetica-Bold" },
  right: { textAlign: "right" },
  sub: { fontSize: 7, color: "#6b7280" },
  badge: {
    borderWidth: 1,
    borderColor: "#d4d4d4",
    borderRadius: 3,
    paddingVertical: 1,
    paddingHorizontal: 4,
    fontSize: 7,
    alignSelf: "flex-start",
  },
  vehicleList: { marginTop: 3, borderLeftWidth: 1.5, borderLeftColor: "#d4d4d4", paddingLeft: 4 },
  vehicleLine: { fontSize: 6.5, color: "#6b7280", lineHeight: 1.35, marginBottom: 1 },
  // Trip columns.
  colTrip: { flex: 1.4 },
  colOrigin: { flex: 2.2 },
  colDest: { flex: 2.2 },
  colMiles: { flex: 1.2, textAlign: "right" },
  colGross: { flex: 1.6, textAlign: "right" },
  colContract: { flex: 1.2 },
  colNet: { flex: 1.6, textAlign: "right" },
  // Deduction columns.
  colDedDesc: { flex: 2.4 },
  colDedType: { flex: 0.8 },
  colDedDate: { flex: 1.2 },
  colDedSplit: { flex: 0.9 },
  colDedMoney: { flex: 1.35, textAlign: "right" },
  // Recurring columns.
  colRecDesc: { flex: 2 },
  colRecDays: { flex: 1.1 },
  colRecDecomp: { flex: 3.2 },
  colRecCharge: { flex: 1.4, textAlign: "right" },
  // COD columns.
  colCodLoad: { flex: 1.5 },
  colCodDate: { flex: 1.4 },
  colCodMethod: { flex: 1 },
  colCodPolicy: { flex: 1.8 },
  colCodMoney: { flex: 1.4, textAlign: "right" },
});

function fmtDate(d: string | null): string {
  return d ? formatDateUTC(d, DATE_OPTS) : DASH;
}

function SummaryRow({
  label,
  cents,
  danger,
}: {
  label: string;
  cents: number;
  danger?: boolean;
}) {
  return (
    <View style={styles.summaryRow}>
      <Text style={[styles.summaryLabel, danger ? styles.danger : {}]}>{label}</Text>
      <Text style={[styles.summaryValue, danger ? styles.danger : {}]}>{formatUSD(cents)}</Text>
    </View>
  );
}

/** The statement document tree — pure, testable without a renderer. */
export function StatementPdfDocument({ vm }: { vm: StatementVM }) {
  const { driver, company, ytd } = vm.header;
  const { meta, moneySummary: s } = vm;
  const deductionRows = vm.deductions;

  const { totalGrossCents: totalGross, totalNetCents: totalNet, totalMiles } = loadsFooterTotals(vm.trips);

  return (
    <Document>
      <Page size="LETTER" style={styles.page}>
        {/* Header: driver identity / company / YTD */}
        <View style={styles.header}>
          <View style={styles.headerCol}>
            <Text style={styles.name}>{driver.name}</Text>
            {driver.address ? <Text style={styles.line}>{driver.address}</Text> : null}
            <Text style={styles.line}>{driver.type}</Text>
            {driver.unitNumber ? (
              <Text style={styles.truckBadge}>Truck {driver.unitNumber}</Text>
            ) : null}
          </View>
          <View style={styles.headerColCenter}>
            <View style={styles.companyIdentity}>
              {/* React-PDF Image is not an HTML image and has no alt prop. */}
              {/* eslint-disable-next-line jsx-a11y/alt-text */}
              {company.logoUrl ? <Image src={company.logoUrl} style={styles.logo} /> : null}
              <View style={styles.companyText}>
                <Text style={styles.name}>{company.name}</Text>
                {company.address ? <Text style={styles.line}>{company.address}</Text> : null}
                {company.phone ? <Text style={styles.line}>{company.phone}</Text> : null}
                {company.usDot || company.mcNumber ? (
                  <Text style={[styles.line, styles.muted]}>
                    {[
                      company.usDot ? `USDOT ${company.usDot}` : null,
                      company.mcNumber ? `MC ${company.mcNumber}` : null,
                    ].filter(Boolean).join(" · ")}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
          <View style={styles.headerColRight}>
            <Text style={styles.ytdLabel}>Year to date</Text>
            <View style={styles.ytdRow}>
              <Text style={styles.muted}>YTD Gross</Text>
              <Text style={styles.bold}>{formatUSD(ytd.grossCents)}</Text>
            </View>
            <View style={styles.ytdRow}>
              <Text style={styles.muted}>YTD Payout</Text>
              <Text style={styles.bold}>{formatUSD(ytd.payoutCents)}</Text>
            </View>
            <View style={styles.ytdRow}>
              <Text style={styles.muted}>YTD Net Pay</Text>
              <Text style={styles.bold}>{formatUSD(ytd.netPayCents)}</Text>
            </View>
          </View>
        </View>

        {/* Meta strip */}
        <View style={styles.metaStrip}>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Statement #</Text>
            <Text style={styles.metaValue}>{meta.statementNumber ?? DASH}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Payroll ID</Text>
            <Text style={styles.metaValue}>{meta.payrollId ?? DASH}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Work Period</Text>
            <Text style={styles.metaValue}>{meta.workPeriodLabel}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Trips / Direct Loads</Text>
            <Text style={styles.metaValue}>{meta.totalTrips} / {vm.trips.length}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Total Vehicles</Text>
            <Text style={styles.metaValue}>{meta.totalVehicles}</Text>
          </View>
          <View style={styles.metaItem}>
            <Text style={styles.metaLabel}>Total Miles</Text>
            <Text style={styles.metaValue}>{meta.totalMiles.toLocaleString("en-US")}</Text>
            {vm.trips.length > 0 && !meta.milesCoverageLabel.startsWith(`${vm.trips.length} of`) ? (
              <Text style={styles.sub}>{meta.milesCoverageLabel}</Text>
            ) : null}
          </View>
        </View>

        {/* Money summary rail */}
        <View style={styles.summary}>
          <View style={styles.summaryInner}>
            <SummaryRow label="Total Gross" cents={s.loadGrossCents} />
            <SummaryRow label="Earning" cents={s.earningCents} />
            {s.codCollectedCents > 0 ? (
              <SummaryRow label="COD Collected by Driver" cents={s.codCollectedCents} danger />
            ) : null}
            {s.recurringCents > 0 ? (
              <SummaryRow label="Recurring" cents={s.recurringCents} danger />
            ) : null}
            {s.deductionsCents > 0 ? (
              <SummaryRow label="Deductions" cents={s.deductionsCents} danger />
            ) : null}
            <SummaryRow label="Net Pay" cents={s.netPayCents} />
            {s.carryAware ? <SummaryRow label="Previous Balance" cents={s.previousBalanceCents} /> : null}
            <View style={styles.summaryRowTotal}>
              <Text style={styles.totalLabel}>Payout</Text>
              <Text style={styles.totalValue}>{formatUSD(s.payoutCents)}</Text>
            </View>
            {s.carryAware ? <SummaryRow label="Closing Balance" cents={s.closingBalanceCents} /> : null}
          </View>
        </View>

        <StatementTripPdfSection rows={vm.tripRows} />

        {/* Direct Loads table */}
        {vm.trips.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Direct Loads</Text>
            <View style={styles.tableHeaderRow}>
              <Text style={[styles.th, styles.colTrip]}>Load</Text>
              <Text style={[styles.th, styles.colOrigin]}>Origin</Text>
              <Text style={[styles.th, styles.colDest]}>Destination</Text>
              <Text style={[styles.th, styles.colMiles]}>Miles</Text>
              <Text style={[styles.th, styles.colGross]}>Gross</Text>
              <Text style={[styles.th, styles.colContract]}>Contract</Text>
              <Text style={[styles.th, styles.colNet]}>Net</Text>
            </View>
            {vm.trips.map((t) => (
              <View key={t.loadId} style={styles.tableRow} wrap={false}>
                <View style={[styles.td, styles.colTrip]}>
                  <Text style={styles.bold}>{t.loadNumber ?? t.loadId}</Text>
                  {t.vehicles.length > 0 ? (
                    <View style={styles.vehicleList}>
                      {t.vehicles.map((vehicle, index) => (
                        <Text
                          key={`${t.loadId}-${vehicle.position}-${index}`}
                          style={styles.vehicleLine}
                        >
                          {vehicle.identityLabel}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                </View>
                <View style={[styles.td, styles.colOrigin]}>
                  <Text>{t.origin}</Text>
                  {t.pickupDate ? <Text style={styles.sub}>{fmtDate(t.pickupDate)}</Text> : null}
                </View>
                <View style={[styles.td, styles.colDest]}>
                  <Text>{t.destination}</Text>
                  {t.deliveryDate ? <Text style={styles.sub}>{fmtDate(t.deliveryDate)}</Text> : null}
                </View>
                <Text style={[styles.td, styles.colMiles]}>
                  {t.miles != null ? t.miles.toLocaleString("en-US") : DASH}
                </Text>
                <View style={[styles.td, styles.colGross]}>
                  {t.grossCents > 0 || t.miles != null ? (
                    <>
                      <Text style={styles.bold}>{formatUSD(t.grossCents)}</Text>
                      {t.ratePerMileCents != null ? (
                        <Text style={styles.sub}>{formatUSD(t.ratePerMileCents)}/mi</Text>
                      ) : null}
                    </>
                  ) : (
                    <Text>{DASH}</Text>
                  )}
                </View>
                <Text style={[styles.td, styles.colContract]}>
                  {t.contractPercent}% of load gross
                </Text>
                <Text style={[styles.td, styles.colNet, styles.bold]}>{formatUSD(t.netCents)}</Text>
              </View>
            ))}
            <View style={styles.tableFootRow}>
              <Text style={[styles.td, styles.colTrip, styles.bold]}>Totals</Text>
              <Text style={[styles.td, styles.colOrigin]} />
              <Text style={[styles.td, styles.colDest]} />
              <Text style={[styles.td, styles.colMiles, styles.bold]}>
                {totalMiles > 0 ? totalMiles.toLocaleString("en-US") : DASH}
              </Text>
              <Text style={[styles.td, styles.colGross, styles.bold]}>{formatUSD(totalGross)}</Text>
              <Text style={[styles.td, styles.colContract]} />
              <Text style={[styles.td, styles.colNet, styles.bold]}>{formatUSD(totalNet)}</Text>
            </View>
          </View>
        ) : null}

        {/* COD Collected by Driver */}
        {vm.codCollected.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>COD Collected by Driver</Text>
            <Text style={[styles.sub, { marginBottom: 5 }]}>COD policy: {vm.codPolicyLabel}</Text>
            <View style={styles.tableHeaderRow}>
              <Text style={[styles.th, styles.colCodLoad]}>Load</Text>
              <Text style={[styles.th, styles.colCodDate]}>Delivered</Text>
              <Text style={[styles.th, styles.colCodMethod]}>Method</Text>
              <Text style={[styles.th, styles.colCodPolicy]}>Applied Policy</Text>
              <Text style={[styles.th, styles.colCodMoney]}>Recovered</Text>
            </View>
            {vm.codCollected.map((line) => (
              <View key={line.loadId} style={styles.tableRow} wrap={false}>
                <Text style={[styles.td, styles.colCodLoad]}>{line.loadNumber ?? line.loadId}</Text>
                <Text style={[styles.td, styles.colCodDate]}>{fmtDate(line.deliveryDate)}</Text>
                <Text style={[styles.td, styles.colCodMethod]}>{line.paymentMethod}</Text>
                <Text style={[styles.td, styles.colCodPolicy]}>{line.policyLabel}</Text>
                <Text style={[styles.td, styles.colCodMoney, styles.danger]}>
                  {formatUSD(line.amountCents)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Other Deductions — plan-backed installment lines only. */}
        {deductionRows.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Other Deductions</Text>
            <View style={styles.tableHeaderRow}>
              <Text style={[styles.th, styles.colDedDesc]}>Description</Text>
              <Text style={[styles.th, styles.colDedType]}>Type</Text>
              <Text style={[styles.th, styles.colDedDate]}>Date</Text>
              <Text style={[styles.th, styles.colDedMoney]}>Total</Text>
              <Text style={[styles.th, styles.colDedSplit]}>Split</Text>
              <Text style={[styles.th, styles.colDedMoney]}>This Statement</Text>
              <Text style={[styles.th, styles.colDedMoney]}>Remaining Balance</Text>
            </View>
            {deductionRows.map((d, i) => (
              <View key={`${d.label}-${i}`} style={styles.tableRow} wrap={false}>
                <Text style={[styles.td, styles.colDedDesc]}>{d.label}</Text>
                <View style={[styles.td, styles.colDedType]}>
                  {d.typeLabel ? <Text style={styles.badge}>{d.typeLabel}</Text> : null}
                </View>
                <Text style={[styles.td, styles.colDedDate]}>{fmtDate(d.date)}</Text>
                <Text style={[styles.td, styles.colDedMoney]}>{d.totalCents == null ? DASH : formatUSD(d.totalCents)}</Text>
                <Text style={[styles.td, styles.colDedSplit, styles.bold]}>{d.splitLabel ?? DASH}</Text>
                <Text style={[styles.td, styles.colDedMoney, styles.danger]}>
                  {formatUSD(d.thisStatementCents)}
                </Text>
                <Text style={[styles.td, styles.colDedMoney, styles.bold]}>
                  {d.remainingCents == null ? DASH : formatUSD(d.remainingCents)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {/* Recurring Deductions */}
        {vm.recurring.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Recurring Deductions</Text>
            <View style={styles.tableHeaderRow}>
              <Text style={[styles.th, styles.colRecDesc]}>Description</Text>
              <Text style={[styles.th, styles.colRecDays]}>Operation Days</Text>
              <Text style={[styles.th, styles.colRecDecomp]}>Decomposition</Text>
              <Text style={[styles.th, styles.colRecCharge]}>Charge</Text>
            </View>
            {vm.recurring.map((r, i) => (
              <View key={`${r.label}-${i}`} style={styles.tableRow} wrap={false}>
                <View style={[styles.td, styles.colRecDesc]}>
                  <Text style={r.waived ? [styles.muted, { textDecoration: "line-through" }] : undefined}>{r.label}</Text>
                  <Text style={[styles.badge, { marginTop: 2 }]}>{r.categoryLabel}</Text>
                  {r.waived ? <Text style={styles.sub}>Waived · {r.waivedReason}</Text> : null}
                </View>
                <Text style={[styles.td, styles.colRecDays]}>{r.operationDays}</Text>
                <Text style={[styles.td, styles.colRecDecomp, styles.sub]}>
                  {r.waived ? `Waived — ${r.decompositionLabel}` : r.decompositionLabel}
                </Text>
                <Text style={[styles.td, styles.colRecCharge, styles.danger]}>
                  {r.waived ? `${formatUSD(r.amountCents)} → ${formatUSD(0)}` : formatUSD(r.appliedAmountCents)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </Page>
    </Document>
  );
}

/**
 * Render a statement VM to a PDF Buffer. The caller owns the org-scoped DB read +
 * buildStatementViewModel (same as the web statement route); this only paints the VM.
 */
export async function renderStatementPdf(vm: StatementVM): Promise<Buffer> {
  let pdfVm = vm;
  const logoUrl = vm.header.company.logoUrl;
  if (logoUrl && !logoUrl.startsWith("data:")) {
    try {
      // @react-pdf 4.5 resolves URL sources, but prefetching lets us sniff the
      // actual bytes (it supports PNG/JPEG, not WebP) and fail soft before the
      // document render. A logo outage never blocks payroll delivery.
      const response = await fetch(logoUrl, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`Logo fetch returned ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      );
      const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      if (!isPng && !isJpeg) throw new Error("Statement PDF logo is not PNG or JPEG");
      const mime = isPng ? "image/png" : "image/jpeg";
      pdfVm = {
        ...vm,
        header: {
          ...vm.header,
          company: {
            ...vm.header.company,
            logoUrl: `data:${mime};base64,${bytes.toString("base64")}`,
          },
        },
      };
    } catch (error) {
      captureError(error, { scope: "statement-pdf.logo" });
      pdfVm = {
        ...vm,
        header: {
          ...vm.header,
          company: { ...vm.header.company, logoUrl: null },
        },
      };
    }
  }
  return renderToBuffer(<StatementPdfDocument vm={pdfVm} />);
}
