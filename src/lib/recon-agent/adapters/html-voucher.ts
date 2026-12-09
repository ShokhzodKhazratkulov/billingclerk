/**
 * REC-1 adapter — HTML payment voucher (roadmap §3, L1): CarsArrive / Acertus / ACV
 * / Montway / Carpool. These arrive as an HTML table copied into plain text, and the
 * ROADMAP GOTCHA is explicit: "HTML email cells are NEWLINE-separated, not inline `|`."
 * So a voucher row's fields land on CONSECUTIVE lines, not one delimited line:
 *
 *   Order ID
 *   17071265
 *   VIN
 *   1FTFW1ET5DFC12345
 *   Amount
 *   $200.00
 *   Payment Date
 *   08/20/2026
 *
 * i.e. a LABEL line followed by its VALUE line. This adapter walks the lines pairing
 * each recognized label to the next non-empty line, accumulating fields until it sees
 * the NEXT "Order ID"/"Order #" label — which starts a new voucher row. That segmenting
 * on the id-label is what turns a flat newline dump back into discrete evidence rows.
 *
 * Recognition (returns [] otherwise): the text must contain an order-id label line
 * ("Order ID" / "Order #" / "Order Number") followed by a value — the shape unique to
 * these vouchers. A single inline CSV line will NOT match (no label/value pairing).
 * ACV older (2024) vouchers omit the Order ID (VIN only) → that row has no ref and is
 * skipped (roadmap §3: unmatchable per-load). payerLabel = "CarsArrive" (coarse — the
 * exact broker is confirmed by signal-2 downstream).
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { adapterTag, parseAmountAtBoundary, parseDateAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "html-voucher";
const PAYER_LABEL = "CarsArrive";

type Field = "ref" | "amount" | "date" | "vin";

/** Classify a LABEL line to the field its NEXT value line feeds, or null when the
 *  line is not a recognized label. Matched by normalized inclusion. */
function classifyLabel(line: string): Field | null {
  const k = line.toLowerCase().replace(/[^a-z0-9]/g, "");
  // Only treat SHORT label lines as labels — a value ("17071265") must never be read
  // as a label. Labels are words; values are ids/amounts/dates.
  if (/\d/.test(k) && !/[a-z]/.test(k)) return null; // pure-digit/amount line → a value
  if (k === "orderid" || k === "ordernumber" || k === "orderno" || k === "order" || k === "loadid" || k === "loadnumber")
    return "ref";
  if (k === "vin") return "vin";
  if (k === "amount" || k === "amountpaid" || k === "paymentamount" || k === "total" || k === "totalpaid")
    return "amount";
  if (k === "paymentdate" || k === "date" || k === "paiddate" || k === "paymentprocessed") return "date";
  return null;
}

interface Row {
  ref?: string;
  amount?: string;
  date?: string;
  vin?: string;
}

function flush(row: Row, drafts: EvidenceDraft[]): void {
  if (!row.ref) return; // no order id → unmatchable (ACV VIN-only voucher), skip
  const { cents, reject } = parseAmountAtBoundary(row.amount ?? null);
  if (reject) return; // garbage amount → drop (never a fabricated $0, C-5)
  drafts.push({
    payerLabel: PAYER_LABEL,
    claimedRef: row.ref,
    amountCents: cents,
    evidenceDate: parseDateAtBoundary(row.date ?? null),
    parsedBy: adapterTag(NAME),
    rawExtract: { ref: row.ref, amount: row.amount ?? null, date: row.date ?? null, vin: row.vin ?? null },
  });
}

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string" || text.trim() === "") return [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);

  const drafts: EvidenceDraft[] = [];
  let cur: Row | null = null;
  let sawRefLabel = false;

  for (let i = 0; i < lines.length; i++) {
    const field = classifyLabel(lines[i]);
    if (field == null) continue;
    // The VALUE is the next non-empty line (blank lines already filtered out).
    const value = i + 1 < lines.length ? lines[i + 1] : null;
    if (value == null) break;
    // GUARD (F2): if that "value" is itself a recognized LABEL, this label's cell was
    // EMPTY (e.g. a Manheim blank Order ID) — its true value was blank-filtered away.
    // Do NOT steal the next label as this field's value (that fabricates a garbage ref
    // AND cell-shifts every following voucher). Treat the value as absent: for a ref
    // that means we still open a row (so the ref-label was seen) but with NO ref, so
    // flush() drops it as unmatchable; for any field, we do NOT advance past the next
    // label — it is processed on the next iteration.
    if (classifyLabel(value) != null) {
      if (field === "ref") {
        sawRefLabel = true;
        if (cur) flush(cur, drafts);
        cur = {}; // ref-label with an EMPTY id → an unmatchable voucher (flush drops it)
      }
      // Do NOT advance i — let the next label be classified normally.
      continue;
    }

    if (field === "ref") {
      sawRefLabel = true;
      // A new Order-ID label starts a new voucher row — flush the previous one.
      if (cur) flush(cur, drafts);
      cur = { ref: value };
    } else if (cur) {
      cur[field] = value;
    }
    // Skip the value line we just consumed.
    i += 1;
  }
  if (cur) flush(cur, drafts);
  // If we never saw an order-id label/value, this wasn't a voucher — return [].
  return sawRefLabel ? drafts : [];
}

export const htmlVoucherAdapter: ReconAdapter = { name: NAME, parse };
