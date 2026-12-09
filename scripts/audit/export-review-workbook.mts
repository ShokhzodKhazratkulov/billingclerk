/**
 * Build the owner's REVIEW workbook (.xlsx) for a billing audit that has not booked anything yet.
 *
 * export-billing-workbook.mts reports an audit AFTER the money moved (it reads the AuditLog).
 * This one reports the DECISION still to be made: every payment the audit believes has already
 * arrived, the verbatim document row that says so, and what stays open either way — so the
 * owner approves (or rejects) row by row before a single invoice is marked Paid.
 *
 * Sheets, in reading order:
 *   1. Summary            — the open book now, what is proposed, what remains, which channels ran.
 *   2. Proposed Bookings  — one row per invoice the audit would book, with its proof.
 *   3. Still Open         — everything still owed if every proposal is accepted, aged.
 *   4. Follow Up          — short/over-pays, amounts the payer named that no invoice matches.
 *   5. Seen Not Applied   — production's own PaymentEvidence rows still unmatched/held.
 *   6. Evidence           — full provenance per proposal: message, document, parser, source row.
 *
 * READ-ONLY. Money is written as NUMBERS in dollars (integer cents converted at this boundary
 * only) so the columns total correctly in Excel.
 *
 * Usage:
 *   node .audit-build/export-review-workbook.mjs --dryrun=<book-dryrun.json> \
 *     --claims=<doc-claims.json> --emails=<sweep.json> --out=~/Downloads/Billing-Review.xlsx
 */
import "dotenv/config";
import fs, { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { withOrg } from "@/lib/with-org";
import { normalizeRef } from "@/lib/recon-agent/normalize";

// SheetJS's ESM entry requires an explicit filesystem for file exports.
XLSX.set_fs(fs);

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3).replace(/^~/, process.env.HOME ?? "~");
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
/** Integer cents → a dollars NUMBER for Excel (never a string — it must sum). */
const dollars = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? null : Math.round(cents) / 100;
const MONEY_FMT = '#,##0.00;[Red]-#,##0.00';
const DATE_FMT = "yyyy-mm-dd";
const day = (d: string | Date | null | undefined) =>
  d ? (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10)) : null;

function finishSheet(ws: XLSX.WorkSheet, opts: { widths: number[]; moneyCols?: string[]; headerRow?: number }) {
  ws["!cols"] = opts.widths.map((w) => ({ wch: w }));
  const headerRow = opts.headerRow ?? 1;
  const range = XLSX.utils.decode_range(ws["!ref"] ?? "A1");
  ws["!autofilter"] = { ref: XLSX.utils.encode_range({ r: headerRow - 1, c: range.s.c }, { r: range.e.r, c: range.e.c }) };
  for (const col of opts.moneyCols ?? []) {
    for (let r = headerRow; r <= range.e.r; r++) {
      const cell = ws[`${col}${r + 1}`];
      if (cell && cell.t === "n") cell.z = MONEY_FMT;
      if (cell && cell.t === "d") cell.z = DATE_FMT;
    }
  }
}

interface Decision {
  loadNumber: string; customer: string; financialsId: string; status: string; action: string;
  reason: string; grossCents: number; docAmountCents: number | null; matcherAmountCents: number | null;
  reference: string | null; paidDate: string | null;
  evidence?: { messageId: string | null; from: string; subject: string; sentAt: string | null; attachment: string | null; sourceRow: string | null; parsedBy: string };
}
interface SweptLine { claimedRef: string; normalizedRef: string; amountCents: number | null; parsedBy: string; payerLabel: string }
interface SweptEmail { documentId: string; storageKey: string; messageId: string | null; date: string | null; from: string; subject: string; lines: SweptLine[] }

async function main() {
  const outPath = arg("out");
  const dryrunPath = arg("dryrun");
  const emailsPath = arg("emails");
  const orgId = arg("org", "") || process.env.GMAIL_ORG_ID || "org_default";

  const decisions = JSON.parse(readFileSync(dryrunPath, "utf8")) as Decision[];
  const proposals = decisions.filter((d) => d.action === "book");
  const proposedIds = new Set(proposals.map((d) => d.financialsId));
  const sweep = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[]; scanned: number; since: string };

  const { financials, evidence } = await withOrg(orgId, async (tx) => {
    const financials = await tx.financials.findMany({
      where: { orgId },
      select: {
        id: true, grossRate: true, invoiceStatus: true, dueDate: true, invoiceNumber: true,
        load: { select: { loadNumber: true, vin: true, deliveryDate: true, customer: { select: { name: true } },
          order: { select: { externalOrderId: true, vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } } } } } },
      },
    });
    const evidence = await tx.paymentEvidence.findMany({
      where: { orgId, status: { in: ["unmatched", "held"] } },
      select: { payerLabel: true, claimedRef: true, amountCents: true, status: true, method: true, parsedBy: true, evidenceDate: true, createdAt: true, rawExtract: true },
      orderBy: { createdAt: "desc" },
    });
    return { financials, evidence };
  });
  const open = financials.filter((f) => f.invoiceStatus !== "Paid");

  // Key the book the way the matcher keys it, so "did any payer line name this invoice?" is
  // answered the same way the reconciliation answered it.
  const keysOf = (f: (typeof financials)[number]) => {
    const out = new Set<string>();
    const push = (raw: string | null | undefined) => { const k = normalizeRef(raw); if (k) out.add(k); };
    push(f.load?.loadNumber);
    const n = normalizeRef(f.load?.loadNumber);
    if (n && /^\d+$/.test(n)) out.add(`10${n}`);
    push(f.load?.vin);
    push(f.load?.order?.externalOrderId);
    for (const v of f.load?.order?.vehicles ?? []) push(v.normalizedVin);
    return out;
  };
  const linesByRef = new Map<string, { line: SweptLine; email: SweptEmail }[]>();
  for (const e of sweep.emails) for (const line of e.lines) {
    const b = linesByRef.get(line.normalizedRef) ?? [];
    b.push({ line, email: e });
    linesByRef.set(line.normalizedRef, b);
  }

  const today = new Date();
  const daysSince = (d: Date | null | undefined) => (d ? Math.floor((today.getTime() - d.getTime()) / 86_400_000) : null);
  const wb = XLSX.utils.book_new();

  // ── 2. Proposed Bookings ───────────────────────────────────────────────────────────
  const proposalRows = proposals
    .sort((a, b) => a.customer.localeCompare(b.customer) || (b.docAmountCents ?? 0) - (a.docAmountCents ?? 0))
    .map((d) => ({
      Load: d.loadNumber,
      Payer: d.customer,
      "Invoice status": d.status,
      "Invoice $": dollars(d.grossCents),
      "Payment $": dollars(d.docAmountCents),
      Confirmation: d.matcherAmountCents !== null ? "both sources" : "payer document only",
      "Payer reference": d.reference ?? "",
      "Paid date": day(d.paidDate),
      "Remittance email": d.evidence?.subject ?? "",
      Sender: d.evidence?.from ?? "",
      "Verbatim row the payer printed": d.evidence?.sourceRow ?? "",
      Parser: d.evidence?.parsedBy ?? "",
    }));
  const wsProposals = XLSX.utils.json_to_sheet(proposalRows);
  finishSheet(wsProposals, { widths: [14, 26, 14, 12, 12, 20, 18, 12, 46, 34, 70, 26], moneyCols: ["D", "E"] });

  // ── 3. Still Open (if every proposal is accepted) ──────────────────────────────────
  const stillOpen = open.filter((f) => !proposedIds.has(f.id));
  const openRows = stillOpen
    .sort((a, b) => b.grossRate - a.grossRate)
    .map((f) => {
      const keys = keysOf(f);
      const hits = [...keys].flatMap((k) => linesByRef.get(k) ?? []);
      return {
        Load: f.load?.loadNumber ?? "",
        Payer: f.load?.customer?.name ?? "",
        Status: f.invoiceStatus,
        "Amount $": dollars(f.grossRate),
        Delivered: day(f.load?.deliveryDate),
        "Days since delivery": daysSince(f.load?.deliveryDate ?? null),
        Due: day(f.dueDate),
        "Payer lines naming this load": hits.length,
        "What the payer named $": hits.length ? dollars(hits[0].line.amountCents) : null,
        "Evidence note": hits.length === 0 ? "no channel spoke to this invoice (NOT proof it is unpaid)" : "amount differs from the invoice — human decides",
      };
    });
  const wsOpen = XLSX.utils.json_to_sheet(openRows);
  finishSheet(wsOpen, { widths: [16, 28, 10, 12, 12, 10, 12, 14, 16, 56], moneyCols: ["D", "I"] });

  // ── 4. Follow Up ───────────────────────────────────────────────────────────────────
  const followRows: Record<string, unknown>[] = [];
  for (const f of stillOpen) {
    const keys = keysOf(f);
    for (const k of keys) for (const hit of linesByRef.get(k) ?? []) {
      if (hit.line.amountCents === null || hit.line.amountCents === f.grossRate) continue;
      followRows.push({
        Kind: hit.line.amountCents > f.grossRate ? "payer named MORE than the invoice" : "payer named LESS than the invoice",
        Load: f.load?.loadNumber ?? "",
        Payer: f.load?.customer?.name ?? "",
        "Invoice $": dollars(f.grossRate),
        "Payer named $": dollars(hit.line.amountCents),
        "Difference $": dollars(hit.line.amountCents - f.grossRate),
        "Remittance email": hit.email.subject,
        "Email date": day(hit.email.date),
        Sender: hit.email.from,
        Parser: hit.line.parsedBy,
      });
    }
  }
  const wsFollow = XLSX.utils.json_to_sheet(
    followRows.length ? followRows : [{ Kind: "none — every payer line either matched an invoice exactly or named no amount" }]
  );
  finishSheet(wsFollow, { widths: [34, 16, 26, 12, 14, 13, 46, 12, 34, 24], moneyCols: ["D", "E", "F"] });

  // ── 5. Seen Not Applied (production's own evidence rows) ───────────────────────────
  const seenRows = evidence.map((e) => ({
    "First seen": day(e.createdAt),
    Payer: e.payerLabel,
    "Reference the payer printed": e.claimedRef,
    "Amount $": dollars(e.amountCents),
    Status: e.status,
    Channel: e.method,
    Parser: e.parsedBy,
    "Why it was not applied": String((e.rawExtract as { agentReasoning?: string } | null)?.agentReasoning ?? "").slice(0, 300),
  }));
  const wsSeen = XLSX.utils.json_to_sheet(seenRows.length ? seenRows : [{ Payer: "none" }]);
  finishSheet(wsSeen, { widths: [12, 28, 26, 12, 12, 14, 18, 90], moneyCols: ["D"] });

  // ── 6. Evidence ────────────────────────────────────────────────────────────────────
  const evidenceRows = proposals.map((d) => ({
    Load: d.loadNumber,
    Payer: d.customer,
    "Payment $": dollars(d.docAmountCents),
    "Message-ID": d.evidence?.messageId ?? "",
    Sender: d.evidence?.from ?? "",
    Subject: d.evidence?.subject ?? "",
    Sent: day(d.evidence?.sentAt ?? null),
    Attachment: d.evidence?.attachment ?? "",
    Parser: d.evidence?.parsedBy ?? "",
    "Verbatim source row": d.evidence?.sourceRow ?? "",
    Confirmation: d.reason,
  }));
  const wsEvidence = XLSX.utils.json_to_sheet(evidenceRows);
  finishSheet(wsEvidence, { widths: [14, 26, 12, 52, 34, 46, 12, 24, 26, 70, 60], moneyCols: ["C"] });

  // ── 1. Summary ─────────────────────────────────────────────────────────────────────
  const sum = (rows: { grossRate: number }[]) => rows.reduce((s, r) => s + r.grossRate, 0);
  const proposedCents = proposals.reduce((s, d) => s + (d.docAmountCents ?? 0), 0);
  const bothSources = proposals.filter((d) => d.matcherAmountCents !== null);
  const summary: (string | number | null)[][] = [
    ["Billing audit — review before booking", null],
    ["Generated", day(today)],
    [null, null],
    ["THE BOOK RIGHT NOW", null],
    ["Open invoices", open.length],
    ["Open AR $", dollars(sum(open))],
    [null, null],
    ["WHAT THIS AUDIT PROPOSES", null],
    ["Invoices to mark Paid", proposals.length],
    ["Amount $", dollars(proposedCents)],
    ["  confirmed by BOTH the production matcher and the payer's document", bothSources.length],
    ["  payer document only (payer split across duplicate Customer records)", proposals.length - bothSources.length],
    [null, null],
    ["IF EVERY PROPOSAL IS ACCEPTED", null],
    ["Invoices still open", stillOpen.length],
    ["Still open $", dollars(sum(stillOpen))],
    [null, null],
    ["CHANNELS CHECKED", null],
    ["Archived remittance emails replayed", sweep.scanned],
    ["Swept since", day(sweep.since)],
    ["Bank statements parsed", 0],
    ["Bank coverage", "NONE this round — no statement PDFs were available. No invoice below has a bank-side verdict."],
    [null, null],
    ["HOW TO READ 'Still Open'", null],
    ["", "'No channel spoke to this invoice' is a COVERAGE statement, not a verdict: brokers who never email a remittance, cheque deposits and the missing bank statements all leave real payments invisible."],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summary);
  wsSummary["!cols"] = [{ wch: 62 }, { wch: 96 }];

  XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");
  XLSX.utils.book_append_sheet(wb, wsProposals, "Proposed Bookings");
  XLSX.utils.book_append_sheet(wb, wsOpen, "Still Open");
  XLSX.utils.book_append_sheet(wb, wsFollow, "Follow Up");
  XLSX.utils.book_append_sheet(wb, wsSeen, "Seen Not Applied");
  XLSX.utils.book_append_sheet(wb, wsEvidence, "Evidence");
  XLSX.writeFile(wb, outPath);
  console.error(`[workbook] ${outPath}`);
  console.error(`[workbook] proposals ${proposals.length} ($${(proposedCents / 100).toFixed(2)}), still open ${stillOpen.length}, seen-not-applied ${evidence.length}`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
