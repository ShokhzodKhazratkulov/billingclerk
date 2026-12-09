/**
 * Server-side invoice PDF renderer (Phase 1a delivery gap). Turns the EXISTING
 * InvoiceVM (src/lib/invoice-document.ts — the one built by the web print view)
 * into a PDF Buffer via @react-pdf/renderer, so a follow-up PR can auto-email
 * the invoice to the broker as an attachment.
 *
 * This is a text-only mirror of the on-screen invoice (components/invoice-
 * document.tsx): company header → bill-to → invoice meta → the single load line
 * → total → remit-to. It CONSUMES the VM as-is — every amount is already integer
 * cents rendered through formatUSD (money.ts, the one settlement-format truth)
 * and every date is a "YYYY-MM-DD" string rendered through formatDateUTC. This
 * module re-derives NO money and NO dates. The logo is deliberately SKIPPED in
 * v1: nothing here fetches a storage object, so no storage pointer ever leaves
 * the server on the PDF path.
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
import type { InvoiceVM } from "@/lib/invoice-document";

const DASH = "—";

function fmtDate(d: string | null): string {
  return d ? formatDateUTC(d) : DASH;
}

// Layout tokens — a printable document, not app chrome. Neutral greys mirror the
// on-screen muted/border palette; money columns are right-aligned.
const styles = StyleSheet.create({
  page: {
    paddingVertical: 40,
    paddingHorizontal: 44,
    fontSize: 10,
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
  companyName: { fontSize: 14, fontFamily: "Helvetica-Bold" },
  metaBlock: { alignItems: "flex-end" },
  invoiceTitle: {
    fontSize: 18,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 1,
    marginBottom: 4,
  },
  metaRow: { fontSize: 10, marginBottom: 1 },
  muted: { color: "#6b7280" },
  statusBadge: {
    marginTop: 4,
    borderWidth: 1,
    borderColor: "#d4d4d4",
    borderRadius: 3,
    paddingVertical: 2,
    paddingHorizontal: 6,
    fontSize: 9,
  },
  section: {
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingVertical: 14,
  },
  sectionLabel: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
    marginBottom: 3,
  },
  billToName: { fontSize: 11, fontFamily: "Helvetica-Bold" },
  line: { fontSize: 10, lineHeight: 1.4 },
  table: { paddingVertical: 14 },
  tableHeaderRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingBottom: 6,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#d4d4d4",
    paddingVertical: 8,
  },
  colDescription: { flex: 3 },
  colVehicle: { flex: 2 },
  colDate: { flex: 1.4 },
  colAmount: { flex: 1.4, textAlign: "right" },
  th: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: "#6b7280",
  },
  totalRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingVertical: 10,
  },
  totalLabel: { fontSize: 11, fontFamily: "Helvetica-Bold", marginRight: 16 },
  totalValue: { fontSize: 13, fontFamily: "Helvetica-Bold" },
  remitBlock: {
    borderTopWidth: 1,
    borderTopColor: "#d4d4d4",
    paddingTop: 14,
  },
  noaBlock: {
    borderWidth: 1.5,
    borderColor: "#111827",
    padding: 12,
    marginTop: 4,
  },
  noaTitle: {
    fontSize: 11,
    fontFamily: "Helvetica-Bold",
    letterSpacing: 0.7,
    marginBottom: 5,
  },
  noaStamp: {
    width: 150,
    maxHeight: 72,
    objectFit: "contain",
    marginBottom: 7,
  },
});

/** The invoice document tree — pure, testable without a renderer. */
export function InvoicePdfDocument({ vm }: { vm: InvoiceVM }) {
  const { company, billTo, line } = vm;
  const accessorialLines = vm.accessorialLines ?? [];
  const usdotMc = [
    company.usDot ? `USDOT ${company.usDot}` : null,
    company.mcNumber ? `MC ${company.mcNumber}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Document>
      <Page size="LETTER" style={styles.page}>
        {/* Header: company identity (left) / invoice meta (right). Text-only —
            no logo fetch (no storage pointer leaves the server). */}
        <View style={styles.header}>
          <View>
            <Text style={styles.companyName}>{company.name}</Text>
            {company.address ? <Text style={styles.line}>{company.address}</Text> : null}
            {company.phone ? <Text style={styles.line}>{company.phone}</Text> : null}
            {usdotMc ? <Text style={[styles.line, styles.muted]}>{usdotMc}</Text> : null}
          </View>
          <View style={styles.metaBlock}>
            <Text style={styles.invoiceTitle}>INVOICE</Text>
            <Text style={styles.metaRow}>
              <Text style={styles.muted}>No. </Text>
              {vm.invoiceNumber}
            </Text>
            <Text style={styles.metaRow}>
              <Text style={styles.muted}>Date </Text>
              {fmtDate(vm.invoiceDate)}
            </Text>
            <Text style={styles.metaRow}>
              <Text style={styles.muted}>Due </Text>
              {fmtDate(vm.dueDate)}
            </Text>
            <Text style={styles.statusBadge}>{vm.status}</Text>
          </View>
        </View>

        {/* Bill-to */}
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Bill to</Text>
          <Text style={styles.billToName}>{billTo.name}</Text>
          {billTo.address ? <Text style={styles.line}>{billTo.address}</Text> : null}
          {billTo.email ? <Text style={styles.line}>{billTo.email}</Text> : null}
        </View>

        {/* Contractual haul line plus approved accessorials. */}
        <View style={styles.table}>
          <View style={styles.tableHeaderRow}>
            <Text style={[styles.th, styles.colDescription]}>Description</Text>
            <Text style={[styles.th, styles.colVehicle]}>Vehicle</Text>
            <Text style={[styles.th, styles.colDate]}>Pickup</Text>
            <Text style={[styles.th, styles.colDate]}>Delivery</Text>
            <Text style={[styles.th, styles.colAmount]}>Amount</Text>
          </View>
          <View style={styles.tableRow}>
            <Text style={styles.colDescription}>{line.description}</Text>
            <Text style={styles.colVehicle}>{line.vehicle ?? DASH}</Text>
            <Text style={styles.colDate}>{fmtDate(line.pickupDate)}</Text>
            <Text style={styles.colDate}>{fmtDate(line.deliveryDate)}</Text>
            <Text style={styles.colAmount}>{formatUSD(line.amountCents)}</Text>
          </View>
          {accessorialLines.map((accessorial) => (
            <View style={styles.tableRow} key={accessorial.id}>
              <Text style={styles.colDescription}>{accessorial.description}</Text>
              <Text style={styles.colVehicle}>{accessorial.vehicle ?? DASH}</Text>
              <Text style={styles.colDate}>{DASH}</Text>
              <Text style={styles.colDate}>{DASH}</Text>
              <Text style={styles.colAmount}>{formatUSD(accessorial.amountCents)}</Text>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Text style={styles.totalLabel}>Total due</Text>
            <Text style={styles.totalValue}>{formatUSD(vm.totalCents)}</Text>
          </View>
        </View>

        {/* ACC-5: factor assignment outranks the carrier remit-to. It was read
            server-side from Financials; the VM contains bounded image bytes,
            never an R2 key or client-supplied pointer. */}
        {vm.factorAssignment ? (
          <View style={styles.noaBlock}>
            {vm.factorAssignment.noaStampDataUri ? (
              // @react-pdf/renderer Image is a PDF primitive and does not expose
              // a DOM alt prop; the adjacent text NOA names the same factor.
              // eslint-disable-next-line jsx-a11y/alt-text
              <Image
                src={vm.factorAssignment.noaStampDataUri}
                style={styles.noaStamp}
              />
            ) : null}
            <Text style={styles.noaTitle}>NOTICE OF ASSIGNMENT</Text>
            <Text style={styles.line}>
              This invoice has been assigned to {vm.factorAssignment.name}. Remit payment directly to:
            </Text>
            <Text style={[styles.line, { fontFamily: "Helvetica-Bold", marginTop: 3 }]}>
              {vm.factorAssignment.name}
            </Text>
            {vm.factorAssignment.remitToAddress ? (
              <Text style={styles.line}>{vm.factorAssignment.remitToAddress}</Text>
            ) : null}
            {vm.factorAssignment.contactEmail ? (
              <Text style={styles.line}>{vm.factorAssignment.contactEmail}</Text>
            ) : null}
            {vm.factorAssignment.contactPhone ? (
              <Text style={styles.line}>{vm.factorAssignment.contactPhone}</Text>
            ) : null}
          </View>
        ) : company.remitTo ? (
          <View style={styles.remitBlock}>
            <Text style={styles.sectionLabel}>Remit payment to</Text>
            <Text style={styles.line}>{company.remitTo}</Text>
          </View>
        ) : null}
      </Page>
    </Document>
  );
}

/**
 * Render an invoice VM to a PDF Buffer. The caller owns the org-scoped DB read +
 * buildInvoiceViewModel (same as the web document route); this only paints the VM.
 */
export function renderInvoicePdf(vm: InvoiceVM): Promise<Buffer> {
  return renderToBuffer(<InvoicePdfDocument vm={vm} />);
}
