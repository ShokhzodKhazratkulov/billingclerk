/**
 * REC-1 adapter — CarsArrive "PAYMENT" notice (audit 2026-08-03, owner-caught).
 *
 * CarsArrive settles a batch by direct deposit and emails a notice from
 * carsarrivepayments@carsarrive.com with the loads in an HTML table:
 *
 *   PAYMENT - J K X Logistics LLC
 *   Please be advised CARSARRIVE has issued payment in the amount of $624.00 to your bank
 *   account ending in *****4811 via direct deposit.
 *   Load      VIN                Year/Make/Model      Delivery Location  Amount  Confirmation #
 *   22386979  5TDKK3DC4CS243126  2012 Toyota Sienna                      290.00  2000785882
 *   22393917  WA1LHAF70HD053358  2017 Audi Q7 2.0 TFSI PRE               334.00  2000785882
 *   Grand Total  $624.00
 *
 * WHY IT WAS MISSED: carsarrive.com IS an allowlisted payer, so all 159 of these notices were
 * collected and tier-1 admitted — and every one produced ZERO drafts, because no adapter knew
 * the shape. cox-csv wants a comma header, html-voucher wants label/value pairs, acv-voucher
 * wants "Bill #". The emails sat in the pipeline looking processed while naming real payments
 * against still-open invoices. Zero-yield on a KNOWN payer is a defect signal, not silence.
 *
 * Row shape: our load number, the VIN, a free-text vehicle/location run, a BARE amount (no "$"
 * — the $ only appears on the header total, which is why a $-anchored regex finds nothing on
 * the rows), then CarsArrive's confirmation number. The confirmation number is the payer's own
 * id and rides in rawExtract for audit; it is NEVER the match key.
 *
 * CROSS-FOOT: the header "issued payment in the amount of $X" is stamped as
 * rawExtract.statedTotalCents so the line-sum guard can catch a mis-mapped column.
 *
 * payerLabel = "CarsArrive"; the CARSARRIVE/CARSARRIVENETWORK alias resolves it to the
 * "Carsarrive Network Inc." customer.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "carsarrive-payment";
const PAYER_LABEL = "CarsArrive";

/** The document signature — the payment sentence, or the payment headline plus the table head. */
const ISSUED_RE = /CARSARRIVE\s+has\s+issued\s+payment/i;
const TABLE_HEAD_RE = /\bLoad\b[\s\S]{0,40}?\bVIN\b[\s\S]{0,60}?\bAmount\b/i;

/**
 * ONE payment row: load number, VIN, a free-text vehicle/location run, the BARE amount, then
 * the confirmation number.
 *
 * THE DESCRIPTION MUST NOT CONTAIN A 6+ DIGIT RUN, and that is the load-bearing rule here —
 * not the length bound. MEASURED 2026-08-03 (gatekeep of this PR): with only the lazy 80-char
 * bound, a row whose Amount cell is BLANK walks the description straight through the
 * confirmation number, the NEXT row's load number and VIN, and binds the NEXT row's amount.
 * On real bytes it produced `22226609 → $525.00` — the money belonging to load 22240503 — and
 * dropped 22240503 entirely. The earlier "bounded and lazy so a row can never absorb the next
 * one" claim was true only by accident: the sampled row's description happened to run 84 chars,
 * 4 over the bound. Shorten the vehicle name (or leave Delivery Location blank, which CarsArrive
 * routinely does) and it absorbs. A load number and a confirmation number are both ≥6 digits, so
 * forbidding a 6-digit run makes crossing a row boundary structurally impossible instead of
 * arithmetically unlikely. A legitimate description holds a model year and a ZIP at most (≤5
 * digits); the VIN rides in its own group, never here.
 *
 * The 80-char bound is KEPT as a second, independent bound — belt and braces on a money path.
 */
const ROW_RE =
  /(\d{6,10})\s+([A-HJ-NPR-Z0-9]{17})\s+((?:(?!\d{6})[^$]){0,80}?)\s+([\d,]+\.\d{2})\s+(\d{6,14})\b/g;
/** The header total — the cross-foot target. */
const TOTAL_RE = /issued\s+payment\s+in\s+the\s+amount\s+of\s+\$?\s*([\d,]+\.\d{2})/i;
/** The printed grand total, when present (a second cross-foot witness). */
const GRAND_TOTAL_RE = /Grand\s+Total\s*\$?\s*([\d,]+\.\d{2})/i;

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];

  const flat = text.replace(/\s+/g, " ");
  const totalRaw = TOTAL_RE.exec(flat)?.[1] ?? GRAND_TOTAL_RE.exec(flat)?.[1] ?? null;
  const statedTotal = totalRaw ? parseAmountAtBoundary(totalRaw).cents : null;

  // DOCUMENT GATE — a payment ASSERTION is required, never the table shape alone. The table
  // head is generic ("Load … VIN … Amount"), carries no payer and no payment token, and this
  // adapter stamps a hardcoded payerLabel, so admitting on the head alone would let any
  // load/VIN/amount table in the mailbox be published as a CarsArrive PAYMENT. It also strips
  // the cross-foot: a head-only document has no stated total, so the line-sum guard has no
  // witness and a mis-mapped column would ride out unverified. Admit on the payment sentence,
  // or on the table head WITH a printed total to cross-foot against.
  if (!ISSUED_RE.test(flat) && !(TABLE_HEAD_RE.test(flat) && statedTotal !== null)) return [];

  const drafts: EvidenceDraft[] = [];
  const seen = new Set<string>();
  for (const m of flat.matchAll(ROW_RE)) {
    const [, loadNumber, vin, description, amountRaw, confirmation] = m;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    if (reject || cents === null) continue;
    const key = `${loadNumber}|${cents}`;
    if (seen.has(key)) continue; // the text and html copies of one body must not double-count
    seen.add(key);
    drafts.push({
      payerLabel: PAYER_LABEL,
      claimedRef: loadNumber,
      amountCents: cents,
      // The notice states no per-load date — only that a deposit was issued. Never invent one.
      evidenceDate: null,
      parsedBy: adapterTag(NAME),
      rawExtract: {
        row: m[0].trim(),
        loadNumber,
        vin,
        vehicle: description.trim(),
        amount: amountRaw,
        confirmationNumber: confirmation,
        ...(statedTotal !== null ? { statedTotalCents: statedTotal } : {}),
      },
    });
  }
  return drafts;
}

export const carsarrivePaymentAdapter: ReconAdapter = { name: NAME, parse };
