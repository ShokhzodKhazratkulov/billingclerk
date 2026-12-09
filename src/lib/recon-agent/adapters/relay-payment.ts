/**
 * REC-1 adapter — Relay Payments notice for a broker payment (billing audit 2026-09-10).
 *
 * uShip pays through Relay ("RELAY PAYMENTS DES:USHP …"); noreply@relaypayments.com emails
 * "Payment Received from uShip Logistics LLC". Flattened body (9 in the mailbox — three notices for
 * each of three payments, Apr–Aug):
 *
 *   A payment from uShip Logistics LLC is waiting for you!
 *   Payment date Aug 25, 2026
 *   Total amount $500.00
 *   Invoice 260724094821HIMM (1-2)
 *   Load number Amount 260724094821HIMM -2 $250.00 260724094821HIMM -1 $250.00
 *
 * Relay itemises per VEHICLE ("<invoice> -2", "<invoice> -1") and prints a single-vehicle
 * invoice bare ("260527090639HIMM $400.00"); the invoice id is what we store as the load number.
 * Rows are grouped by invoice id and emitted as ONE draft per invoice carrying the summed amount
 * — a per-vehicle draft could never equal the invoice face. A summed amount is not printed in the
 * notice, so the verbatim guard leaves a multi-vehicle invoice unverified and a human confirms it
 * (the "Total amount" cross-foot still has to hold); a single-vehicle row grounds verbatim.
 *
 * Relay sends THREE notices per payment — "A payment from X is waiting for you!", "JKX … has
 * been paid $N by X" and "A payment from X has been completed via ACH" — with the same table;
 * all three are read (identical drafts collapse at intake), so a completion notice never falls
 * through to the LLM fallback.
 *
 * payerLabel = the broker Relay names ("uShip Logistics LLC"), never Relay — Relay is the rails.
 * Dates are month-name ("Aug 25, 2026"): converted through a month table, never `new Date(str)`.
 */
import type { ReconAdapter, EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { AMOUNT_TOKEN_CENTS, adapterTag, parseAmountAtBoundary } from "@/lib/recon-agent/adapters/types";

const NAME = "relay-payment";

const HEADLINE_RES = [
  /A\s+payment\s+from\s+(.+?)\s+(?:is\s+waiting\s+for\s+you|has\s+been\s+completed)/i,
  // Bounded capture: the poller prepends "Subject: … has been paid $800.00 by uShip …", and an
  // unbounded lazy group ran from the subject through a logo URL to the body's "Pay to"
  // (re-verify panel, all three real notices). The subject line is also stripped below.
  /has\s+been\s+paid\s+(?:\$\s*[\d,.]+\s+)?by\s+([^[\]$\n]{2,80}?)\s+Pay\s+to\b/i,
];
const RAILS_RE = /relaypayments\.com|\bRelay\b/i;
const TOTAL_RE = new RegExp(String.raw`Total\s+amount\s+\$\s*(${AMOUNT_TOKEN_CENTS})`, "i");
const DATE_RE = /Payment\s+date\s+([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),\s+(\d{4})/;
const ROWS_START_RE = /Load\s+number\s+Amount/i;
/** "260724094821HIMM -2 $250.00" / "260604151328HIKK - 2 $500.00" / bare "260527090639HIMM $400.00".
 *  Upper-case + digits only, so the lower-case "Total amount $…" label can never match. */
const ROW_RE = new RegExp(String.raw`\b([A-Z0-9]{8,})(?:\s*-\s*(\d{1,2}))?\s+\$\s*(${AMOUNT_TOKEN_CENTS})`, "g");
const MONTHS: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

function parse(text: string): EvidenceDraft[] {
  if (typeof text !== "string") return [];
  // The payer is read from the BODY: the subject line repeats the headline with an amount and
  // would let a capture start there.
  const flat = text.replace(/^Subject:.*$/im, "").replace(/\s+/g, " ");
  const headline = HEADLINE_RES.map((re) => re.exec(flat)).find((m) => m !== null) ?? null;
  const rowsAt = flat.search(ROWS_START_RE);
  if (!headline || rowsAt < 0 || !RAILS_RE.test(flat)) return [];
  const payer = headline[1].trim();

  const total = parseAmountAtBoundary(TOTAL_RE.exec(flat)?.[1]);
  const statedTotalCents = total.reject ? null : total.cents;
  const dm = DATE_RE.exec(flat);
  const month = dm ? MONTHS[dm[1]] : undefined;
  const evidenceDate = dm && month ? `${dm[3]}-${month}-${dm[2].padStart(2, "0")}` : null;

  const byInvoice = new Map<string, { cents: number; rows: string[] }>();
  for (const m of flat.slice(rowsAt).matchAll(ROW_RE)) {
    const [row, invoice, , amountRaw] = m;
    const { cents, reject } = parseAmountAtBoundary(amountRaw);
    if (reject || cents === null) continue;
    const acc = byInvoice.get(invoice) ?? { cents: 0, rows: [] };
    acc.cents += cents;
    acc.rows.push(row.trim());
    byInvoice.set(invoice, acc);
  }
  return [...byInvoice].map(([invoice, acc]) => ({
    payerLabel: payer,
    claimedRef: invoice,
    amountCents: acc.cents,
    evidenceDate,
    parsedBy: adapterTag(NAME),
    rawExtract: {
      row: acc.rows.join(" · "),
      invoice,
      vehicleRows: acc.rows.length,
      rails: "Relay Payments",
      ...(statedTotalCents !== null ? { statedTotalCents } : {}),
    },
  }));
}

export const relayPaymentAdapter: ReconAdapter = { name: NAME, parse };
