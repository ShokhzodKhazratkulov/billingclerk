/**
 * REC-1 adapter — ACERTUS / Metrogistics NetSuite "Payment Voucher" (billing audit 2026-09-10).
 *
 * ACERTUS pays by ACH ("METROGISTICS DES:PAYMENT") and emails a voucher from
 * billing@acertusdelivers.com (or an ACERTUS billing coordinator) with subject
 * "Payment Notification <ref>/<n>". The HTML table flattens to ONE run (measured on all 27
 * vouchers in the jkxlogistics mailbox, 2026-03-18 → 2026-08-24):
 *
 *   Reference Number Payment Date Currency 00008651/421 4/6/2026 USD
 *   Description Order ID Load ID Due Date Amount Due Payment Amount 16704777
 *   4/5/2026 $232.80 $232.80 16700951 4/5/2026 $232.80 $232.80   Amount $465.60
 *
 * One row = Order ID · Due Date · Amount Due · Payment Amount. The Order ID IS our load number
 * for ACERTUS work. A DRY-RUN fee prints the word "DRYRUN" where the order id would be
 * ("DRYRUN 2/16/2026 $100.00 $100.00") — it names no load, so it yields no draft and the
 * voucher total no longer cross-foots, which is the honest result.
 *
 * WHY IT WAS MISSED: acv-voucher (the other NetSuite voucher) anchors on "Bill #<id>", which
 * ACERTUS never prints, and html-voucher wants label/value pairs. Every ACERTUS voucher was
 * collected, admitted as a strong remittance, and produced ZERO rows — 31 ACERTUS invoices
 * ($10,180.95) marked Paid with no machine-read evidence behind them, and open ACERTUS invoices
 * whose payment sat unread (DEFECT_LOG C-16).
 *
 * The header "Reference Number" (00008651/421) is the payer's remittance id — audit metadata
 * only, NEVER the match key (the acv-voucher wrong-field trap).
 *
 * ONE DRAFT PER ORDER, rows summed. ACERTUS pays two units of one order as two identical rows
 * (voucher 00008958/249, 2026-06-18: "17402165 … $291.00 $291.00" twice, Amount $582.00, and the
 * load's invoice is $582.00). Two identical drafts would not survive intake — the seam de-dupes
 * ref|amount|date within a blob (intake-drafts.ts) — so the second unit would silently vanish and
 * the $582.00 invoice would meet a single $291.00 row: a false short-pay on money paid in full
 * (gatekeep panel, 2026-09-10). Summing per order is the Relay pattern; the unit count rides in
 * rawExtract. When the order's sum is not printed anywhere (a mixed voucher), the verbatim guard
 * leaves it unverified and a human decides — the safe direction. Only an identical second COPY
 * of the whole table (text + html parts of one body) is ignored.
 *
 * payerLabel = "Acertus" (normalizePayerName → ACERTUS, the MetroGistics family alias).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN_CENTS, adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "acertus-voucher";
const PAYER_LABEL = "Acertus";

/** The voucher's own column header — the document signature. Whitespace-flexible because the
 *  flattened HTML wraps at arbitrary points. */
const HEADER_RE = /Description\s+Order\s+ID\s+Load\s+ID\s+Due\s+Date\s+Amount\s+Due\s+Payment\s+Amount/gi;
/** The voucher total that closes the table ("… $232.80   Amount $465.60"). "Amount Due" in
 *  the header never matches: it is followed by a word, not a "$". */
const TOTAL_RE = new RegExp(String.raw`\bAmount\s+\$\s*(${AMOUNT_TOKEN_CENTS})`, "i");
/** One row: an order id (6+ digits) or the literal DRYRUN, the due date, then TWO $-amounts
 *  (Amount Due, Payment Amount — the payment is the SECOND). Anchored on the two-amount shape
 *  so a stray id elsewhere in the run can never bind a neighbour's money. */
const ROW_RE = new RegExp(String.raw`\b(\d{6,12}|DRYRUN)\s+(\d{1,2}\/\d{1,2}\/\d{4})\s+\$\s*(${AMOUNT_TOKEN_CENTS})\s+\$\s*(${AMOUNT_TOKEN_CENTS})`, "g");
/** "Reference Number Payment Date Currency 00008651/421 4/6/2026 USD" — header ref + date. */
const HEADER_REF_RE = /Reference\s+Number\s+Payment\s+Date\s+Currency\s+(\d{5,}\/\d{1,4})\s+(\d{1,2}\/\d{1,2}\/\d{4})/i;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const flat = text.replace(/\s+/g, " ");
  const headers = [...flat.matchAll(HEADER_RE)];
  if (headers.length === 0) return [];

  const header = HEADER_REF_RE.exec(flat);
  const headerRef = header?.[1] ?? null;
  const paymentDate = header ? parseDateAtBoundary(header[2]) : null;

  const drafts: EvidenceDraft[] = [];
  const seenRegions = new Set<string>();
  for (let h = 0; h < headers.length; h++) {
    const start = (headers[h].index ?? 0) + headers[h][0].length;
    const next = h + 1 < headers.length ? headers[h + 1].index ?? flat.length : flat.length;
    let region = flat.slice(start, next);
    const total = TOTAL_RE.exec(region);
    if (total) region = region.slice(0, total.index);
    if (seenRegions.has(region)) continue; // a second copy of the same table (text + html)
    seenRegions.add(region);
    const statedTotal = total ? parseAmountAtBoundary(total[1]) : { cents: null };
    const statedTotalCents = statedTotal.reject ? null : statedTotal.cents;

    const byOrder = new Map<string, { cents: number; rows: string[]; dueDate: string }>();
    for (const m of region.matchAll(ROW_RE)) {
      const [row, orderId, dueDate, , paidRaw] = m;
      if (orderId === "DRYRUN") continue; // a dry-run fee names no load
      const { cents, reject } = parseAmountAtBoundary(paidRaw);
      if (reject || cents === null) continue;
      const acc = byOrder.get(orderId) ?? { cents: 0, rows: [], dueDate };
      acc.cents += cents;
      acc.rows.push(row.trim());
      byOrder.set(orderId, acc);
    }
    for (const [orderId, acc] of byOrder) {
      drafts.push({
        payerLabel: PAYER_LABEL,
        claimedRef: orderId,
        amountCents: acc.cents,
        // The header Payment Date is when the ACH is created; the row date is the due date.
        evidenceDate: paymentDate ?? parseDateAtBoundary(acc.dueDate),
        parsedBy: adapterTag(NAME),
        rawExtract: {
          // The verbatim printed row when the order has one; the rows joined when it has several
          // (the claims producer then finds no single printed row and a human confirms).
          row: acc.rows.join(" "),
          orderId,
          units: acc.rows.length,
          dueDate: acc.dueDate,
          headerReference: headerRef, // the payer's remittance id — never the match key
          source: "acertus-netsuite-voucher",
          ...(statedTotalCents !== null ? { statedTotalCents } : {}),
        },
      });
    }
  }
  return drafts;
}

export const acertusVoucherAdapter: ReconAdapter = { name: NAME, parse };
