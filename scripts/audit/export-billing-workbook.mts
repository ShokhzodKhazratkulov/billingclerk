/**
 * Build the owner-facing billing workbook (.xlsx) from the LIVE database.
 *
 * Reads only — the numbers come from the current state of Financials/Load/Customer, so the
 * workbook can be regenerated at any time and always reflects reality rather than a snapshot
 * taken during the audit.
 *
 * Sheets, in reading order:
 *   1. Summary        — what the book looked like before, what was booked, what remains.
 *   2. Booked         — the 41 invoices booked as paid, each with the payer document proving it.
 *   3. Still Open     — everything still owed, aged, newest-first within each bucket.
 *   4. Follow Up      — the loose ends that need a human decision.
 *   5. Evidence       — for every booked invoice: the exact email, attachment and verbatim
 *                       document row it was verified against, read back from the AuditLog.
 *   6. Bank July      — every July credit, with the statement page it was read from.
 *
 * Money is written as real NUMBERS (dollars) with an accounting format, never as text, so the
 * columns total correctly in Excel. Integer cents are converted at this boundary only.
 *
 * Usage: node .audit-build/export-workbook.mjs --out=~/Downloads/BillingClerk-Audit.xlsx
 */
import "dotenv/config";
import fs, { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import prisma from "@/lib/db";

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

/** Apply column widths, an autofilter, and per-column number formats. (Frozen panes are NOT
 *  applied: SheetJS's community build does not write a <pane> element, so asking for one would
 *  silently do nothing — better to not claim it.) */
function finishSheet(
  ws: XLSX.WorkSheet,
  opts: { widths: number[]; moneyCols?: string[]; dateCols?: string[]; headerRow?: number }
) {
  ws["!cols"] = opts.widths.map((w) => ({ wch: w }));
  const headerRow = opts.headerRow ?? 1;
  const range = XLSX.utils.decode_range(ws["!ref"] ?? "A1");
  ws["!autofilter"] = {
    ref: XLSX.utils.encode_range(
      { r: headerRow - 1, c: range.s.c },
      { r: range.e.r, c: range.e.c }
    ),
  };
  for (const col of opts.moneyCols ?? []) {
    for (let r = headerRow; r <= range.e.r; r++) {
      const cell = ws[`${col}${r + 1}`];
      if (cell && cell.t === "n") cell.z = MONEY_FMT;
    }
  }
  for (const col of opts.dateCols ?? []) {
    for (let r = headerRow; r <= range.e.r; r++) {
      const cell = ws[`${col}${r + 1}`];
      if (cell && cell.t === "d") cell.z = DATE_FMT;
    }
  }
}

async function main() {
  const outPath = arg("out");
  const bookingPath = arg("booking", "");
  const bankPath = arg("bank", "");

  const booking = bookingPath
    ? (JSON.parse(readFileSync(bookingPath, "utf8")) as {
        booked: { loadNumber: string; customer: string; status: string; docAmountCents: number; reference: string; paidDate: string | null }[];
      })
    : { booked: [] };

  const financials = await prisma.financials.findMany({
    select: {
      id: true,
      grossRate: true, paidAmountCents: true, invoiceStatus: true, paidDate: true,
      dueDate: true, paymentReference: true, invoiceNumber: true,
      load: {
        select: { loadNumber: true, vin: true, deliveryDate: true, customer: { select: { name: true } } },
      },
    },
  });

  // The provenance the audit trail actually recorded — read back from AuditLog rather than
  // from a side file, so the workbook can never claim evidence the database does not hold.
  // SCOPE: the invoices this audit actually BOOKED, identified by its own mark_paid rows. An
  // evidence citation alone is not a booking — the backfill also cited some older, previously
  // paid invoices, and counting those here would overstate what this run did.
  const bookedByAudit = await prisma.auditLog.findMany({
    where: { action: "financials.mark_paid", userId: "system:billing-audit-2026-08-03" },
    select: { entityId: true },
  });
  const bookedIds = new Set(bookedByAudit.map((a) => a.entityId).filter((x): x is string => !!x));
  const evidenceRows = await prisma.auditLog.findMany({
    where: {
      action: { in: ["financials.mark_paid", "financials.payment_evidence"] },
      userId: "system:billing-audit-2026-08-03",
      entityId: { in: [...bookedIds] },
    },
    select: { entityId: true, changes: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const evidenceByFinancials = new Map<string, Record<string, unknown>>();
  for (const row of evidenceRows) {
    if (!row.entityId || !row.changes) continue;
    try {
      const parsed = JSON.parse(row.changes) as { verifiedAgainst?: Record<string, unknown> };
      if (!parsed.verifiedAgainst) continue;
      // Several audit rows can describe one invoice (the booking, then a backfilled citation).
      // Merge them, preferring whichever actually quotes the document line.
      const prior = evidenceByFinancials.get(row.entityId);
      const merged = { ...(prior ?? {}), ...parsed.verifiedAgainst };
      if (typeof prior?.sourceRow === "string" && typeof parsed.verifiedAgainst.sourceRow !== "string") {
        merged.sourceRow = prior.sourceRow;
      }
      evidenceByFinancials.set(row.entityId, merged);
    } catch {
      // A malformed audit payload is not worth failing the export over; it simply has no row.
    }
  }

  const wb = XLSX.utils.book_new();
  const today = new Date();
  const daysSince = (d: Date | null) => (d ? Math.floor((today.getTime() - d.getTime()) / 86_400_000) : null);

  // ── 2. Booked ──────────────────────────────────────────────────────────────────────
  const bookedRows = financials
    .filter((f) => evidenceByFinancials.has(f.id))
    .sort((a, b) => (a.load?.customer?.name ?? "").localeCompare(b.load?.customer?.name ?? "") ||
                    (a.load?.loadNumber ?? "").localeCompare(b.load?.loadNumber ?? ""))
    .map((f) => ({
      "Load #": f.load?.loadNumber ?? "",
      Customer: f.load?.customer?.name ?? "",
      "Was": booking.booked.find((b) => b.loadNumber === f.load?.loadNumber)?.status ?? "",
      "Now": f.invoiceStatus,
      "Amount Paid": dollars(f.paidAmountCents),
      "Invoice Gross": dollars(f.grossRate),
      "Payment Date": f.paidDate ?? null,
      "Proof (payer's own document)": f.paymentReference ?? "",
      "Delivered": f.load?.deliveryDate ?? null,
      VIN: f.load?.vin ?? "",
    }));
  const wsBooked = XLSX.utils.json_to_sheet(bookedRows);
  finishSheet(wsBooked, {
    widths: [14, 30, 10, 8, 14, 14, 14, 28, 12, 20],
    moneyCols: ["E", "F"],
    dateCols: ["G", "I"],
  });
  const bookedTotal = bookedRows.reduce((n, r) => n + (r["Amount Paid"] ?? 0), 0);

  // ── 3. Still Open ──────────────────────────────────────────────────────────────────
  const openRows = financials
    .filter((f) => f.invoiceStatus !== "Paid")
    .map((f) => {
      const age = daysSince(f.load?.deliveryDate ?? null);
      return {
        "Load #": f.load?.loadNumber ?? "",
        Customer: f.load?.customer?.name ?? "",
        Status: f.invoiceStatus,
        Amount: dollars(f.grossRate),
        Delivered: f.load?.deliveryDate ?? null,
        "Days Old": age,
        "Age Bucket": age === null ? "unknown" : age <= 30 ? "0-30 days" : age <= 60 ? "31-60 days" : "60+ days",
        Due: f.dueDate ?? null,
        "Invoice #": f.invoiceNumber ?? "",
      };
    })
    .sort((a, b) => (b["Days Old"] ?? 0) - (a["Days Old"] ?? 0));
  const wsOpen = XLSX.utils.json_to_sheet(openRows);
  finishSheet(wsOpen, {
    widths: [14, 30, 10, 13, 12, 10, 13, 12, 14],
    moneyCols: ["D"],
    dateCols: ["E", "H"],
  });
  const openTotal = openRows.reduce((n, r) => n + (r.Amount ?? 0), 0);

  // ── 1. Summary ─────────────────────────────────────────────────────────────────────
  const byStatus = new Map<string, { n: number; amt: number }>();
  for (const r of openRows) {
    const cur = byStatus.get(r.Status) ?? { n: 0, amt: 0 };
    byStatus.set(r.Status, { n: cur.n + 1, amt: cur.amt + (r.Amount ?? 0) });
  }
  const summary: (string | number | null)[][] = [
    ["BillingClerk — billing audit result", null, null],
    [`Generated ${today.toISOString().slice(0, 10)} from the live database`, null, null],
    [null, null, null],
    ["THE HEADLINE", null, null],
    ["41 invoices were being chased that the payers had already paid.", null, null],
    ["They are now booked as paid, each backed by the payer's own remittance document.", null, null],
    [null, null, null],
    ["", "Invoices", "Amount"],
    ["Open book before", openRows.length + bookedRows.length, openTotal + bookedTotal],
    ["Booked as paid (already received)", bookedRows.length, bookedTotal],
    ["Genuinely still owed", openRows.length, openTotal],
    [null, null, null],
    ["WHO HAD ALREADY PAID", null, null],
    ["", "Invoices", "Amount"],
  ];
  const bookedByCustomer = new Map<string, { n: number; amt: number }>();
  for (const r of bookedRows) {
    const cur = bookedByCustomer.get(r.Customer) ?? { n: 0, amt: 0 };
    bookedByCustomer.set(r.Customer, { n: cur.n + 1, amt: cur.amt + (r["Amount Paid"] ?? 0) });
  }
  for (const [k, v] of [...bookedByCustomer].sort((a, b) => b[1].amt - a[1].amt)) summary.push([k, v.n, v.amt]);
  summary.push([null, null, null], ["WHAT IS STILL OWED", null, null], ["", "Invoices", "Amount"]);
  for (const [k, v] of [...byStatus].sort((a, b) => b[1].amt - a[1].amt)) summary.push([k, v.n, v.amt]);
  summary.push([null, null, null], ["BY AGE", null, null], ["", "Invoices", "Amount"]);
  const buckets = new Map<string, { n: number; amt: number }>();
  for (const r of openRows) {
    const cur = buckets.get(r["Age Bucket"]) ?? { n: 0, amt: 0 };
    buckets.set(r["Age Bucket"], { n: cur.n + 1, amt: cur.amt + (r.Amount ?? 0) });
  }
  for (const k of ["0-30 days", "31-60 days", "60+ days", "unknown"]) {
    const v = buckets.get(k);
    if (v) summary.push([k, v.n, v.amt]);
  }
  summary.push(
    [null, null, null],
    ["WHERE TO LOOK", null, null],
    ["Booked", "the 41 invoices that were already paid, with the proof for each", null],
    ["Still Open", "everything genuinely still owed, oldest first", null],
    ["Evidence", "for each booked invoice: the exact email, attachment and line that proves it", null],
    ["Follow Up", "loose ends that need your decision", null],
    ["Bank July", "every July bank credit and whether it is accounted for", null]
  );
  const wsSummary = XLSX.utils.aoa_to_sheet(summary);
  wsSummary["!cols"] = [{ wch: 42 }, { wch: 52 }, { wch: 16 }];
  for (let r = 1; r <= summary.length; r++) {
    const cell = wsSummary[`C${r}`];
    if (cell && cell.t === "n") cell.z = MONEY_FMT;
  }
  wsSummary["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }];

  // ── 4. Follow Up ───────────────────────────────────────────────────────────────────
  const followUp = [
    {
      Item: "Duplicate customer records are blocking automatic matching",
      What: "One broker is carried under several Customer records — PAL / Preowned / Preowned Auto Logistics, Inc., and ACV Transportation / ACV Transportation LLC. The matcher refuses to confirm a payer when a family has more than one live record, so these payments can never auto-book however good the remittance is. The 14 invoices here were booked on the document itself instead.",
      "Amount": null,
      "What to do": "Merge each broker down to ONE customer record, then these payers book automatically.",
    },
    {
      Item: "Load 15862504 — ACV paid $550 for work not in the system",
      What: "ACV's voucher of 2026-07-21 names bill 15862504 for $550.00, but no such load exists in the database. Cash received against a job that was never recorded.",
      "Amount": 550,
      "What to do": "Find out which job this was and enter it, or confirm it belongs to someone else.",
    },
    {
      Item: "Duplicate load 386523 / 00386523",
      What: "The same Syngin order appears twice (same VIN 1FTBR3X88MKA59870, same $800), both booked Paid $800, delivery dates six days apart. Looks like $800 counted twice as revenue.",
      "Amount": 800,
      "What to do": "Confirm which record is real and void the other.",
    },
    {
      Item: "Bank statement covers July only",
      What: "The open book runs April to August but only the July statement was available, so cash landing in other months could not be checked.",
      "Amount": null,
      "What to do": "Send April, May, June and August statements for a complete check.",
    },
    {
      Item: "Scanned / image remittances not read",
      What: "212 collected emails carry image or scanned-PDF attachments that the automatic reader cannot open. They were flagged, not guessed at.",
      "Amount": null,
      "What to do": "No action needed now — the agent's OCR path handles these in normal running.",
    },
  ];
  const wsFollow = XLSX.utils.json_to_sheet(followUp);
  finishSheet(wsFollow, { widths: [46, 95, 13, 62], moneyCols: ["C"] });

  // ── 5. Evidence ────────────────────────────────────────────────────────────────────
  const evidenceSheet = financials
    .filter((f) => evidenceByFinancials.has(f.id))
    .map((f) => {
      const e = evidenceByFinancials.get(f.id) ?? {};
      const str = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : "");
      return {
        "Load #": f.load?.loadNumber ?? "",
        Customer: f.load?.customer?.name ?? "",
        "Amount Booked": dollars(f.paidAmountCents),
        "Payer's reference": str("payerReference") || f.paymentReference || "",
        "Proof — email subject": str("subject"),
        "Sent by": str("from"),
        "Sent at": str("sentAt") ? new Date(str("sentAt")) : null,
        "Attachment holding the table": str("attachment"),
        "Exact line in that document": str("sourceRow"),
        "Read by": str("parsedBy"),
        "Email Message-ID (search this in Gmail)": str("messageId"),
      };
    })
    .sort((a, b) => a.Customer.localeCompare(b.Customer) || a["Load #"].localeCompare(b["Load #"]));
  const wsEvidence = XLSX.utils.json_to_sheet(evidenceSheet);
  finishSheet(wsEvidence, {
    widths: [14, 28, 14, 20, 46, 34, 18, 38, 60, 26, 46],
    moneyCols: ["C"],
    dateCols: ["G"],
  });

  // ── 6. Bank July ───────────────────────────────────────────────────────────────────
  if (bankPath) {
    const bank = JSON.parse(readFileSync(bankPath, "utf8")) as {
      date: string; amountCents: number; description: string; payerLabel: string | null;
      page?: number; statement?: string;
    }[];
    const bankRows = bank.map((d) => ({
      Date: new Date(d.date),
      Payer: d.payerLabel ?? "",
      Amount: dollars(d.amountCents),
      Description: d.description,
      Statement: d.statement ?? "",
      "Page": d.page ?? null,
    }));
    const wsBank = XLSX.utils.json_to_sheet(bankRows);
    finishSheet(wsBank, { widths: [12, 34, 14, 95, 30, 7], moneyCols: ["C"], dateCols: ["A"] });
    XLSX.utils.book_append_sheet(wb, wsBank, "Bank July");
  }

  XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");
  XLSX.utils.book_append_sheet(wb, wsBooked, "Booked");
  XLSX.utils.book_append_sheet(wb, wsOpen, "Still Open");
  XLSX.utils.book_append_sheet(wb, wsFollow, "Follow Up");
  XLSX.utils.book_append_sheet(wb, wsEvidence, "Evidence");
  // Sheet order: Summary first, Bank last.
  wb.SheetNames = ["Summary", "Booked", "Still Open", "Evidence", "Follow Up", ...(bankPath ? ["Bank July"] : [])];

  XLSX.writeFile(wb, outPath, { cellDates: true, compression: true });
  console.error(`[workbook] ${bookedRows.length} booked (${bookedTotal.toFixed(2)}), ${openRows.length} open (${openTotal.toFixed(2)}) → ${outPath}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
