/**
 * Reconciliation agent (REC-1) — the PURE adapter contract. No db/fetch. Every
 * per-payer adapter is a deterministic parser: pasted text → draft evidence rows.
 * L1 (roadmap §2): "every payer speaks a different dialect" — the agent is a FLEET
 * of per-payer adapters behind one reconciliation core, NOT one model asked to read
 * the email. Each adapter recognizes ONE family's format and returns [] otherwise.
 */
import { toCentsStrict, MoneyError } from "@/lib/money";

/**
 * ONE parsed remittance line, before it becomes a PaymentEvidence row. amountCents
 * is integer CENTS (via toCentsStrict at the boundary) or null when the line named
 * NO amount — NEVER 0 (C-5). evidenceDate is an ISO date string ("YYYY-MM-DD") or
 * null. rawExtract is the raw cells the adapter saw (audit + re-parse snapshot).
 * parsedBy is the extractor tag ("adapter:cox-csv" | … | "llm-fallback").
 *
 * AMOUNT SIGN CONTRACT (relied on by verbatim-amount.ts guard 1): amountCents, when
 * non-null, is ALWAYS a POSITIVE integer — it flows through parseAmountAtBoundary →
 * toCentsStrict, which THROWS on any non-positive value. Negative/zero amounts never
 * reach an EvidenceDraft, so the verbatim-grounding guard is a positive-only check.
 *
 * OPTIONAL STATED-TOTAL (PR-3 guard 2): a document that STATES a total (the ACV voucher's
 * header "Amount    $440.00" line) can stamp `rawExtract.statedTotalCents` (integer cents)
 * on EVERY draft it emits from that blob. It is NOT a new top-level EvidenceDraft field —
 * per the PR-3 contract decision it rides in rawExtract as per-blob AUDIT metadata (like the
 * ACV headerReference), a match-irrelevant value that needs no schema/type change. The
 * line-sum cross-foot (line-sum.ts) reads it back to catch a whole-table mis-map (the sum of
 * the line amounts not equalling the stated total). Adapters that cannot read a stated total
 * simply omit it (guard 2 is a no-op for that blob; guard 1 still grounds each amount).
 */
export interface EvidenceDraft {
  payerLabel: string;
  claimedRef: string;
  amountCents: number | null;
  evidenceDate: string | null;
  parsedBy: string;
  rawExtract: Record<string, unknown>;
}

/** A parser that recognizes ONE payer family. total (never throws): returns [] when
 *  the text is not its format, and a tagged draft array when it is. */
export interface ReconAdapter {
  /** The adapter tag, e.g. "cox-csv" — parsedBy is "adapter:<name>". */
  name: string;
  parse(text: string): EvidenceDraft[];
}

/** Build the parsedBy tag for an adapter. */
export function adapterTag(name: string): string {
  return `adapter:${name}`;
}

/**
 * A dollar-amount TOKEN as regex source, for adapters to embed in their own patterns (it has no
 * capture group — wrap it). Comma-grouped ("1,500") or bare ("1500") digits, then either the two
 * cents digits or a boundary. The shape the adapters used before, `\d{1,3}(?:,\d{3})*(?:\.\d{2})?`,
 * matched only "147" of a comma-less "$1475" — a $1,475 payment became a $147 draft — and payers
 * do print that shape (Relay "Total amount $1400.00", AHX "Total: $475"). Without cents the
 * boundary refuses a half-read token ("1,50", "1500.5") instead of truncating it; WITH cents the
 * amount is complete, so a PDF column glued onto it ("SUV $500.00107059") still reads $500.00
 * (D-2026-0910-22, C-5).
 */
export const AMOUNT_TOKEN = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2}|(?!\d|[.,]\d))`;
/** AMOUNT_TOKEN with the cents REQUIRED ("1500.00", "1,500.00"), for columns that always print them. */
export const AMOUNT_TOKEN_CENTS = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}`;

/**
 * Parse a dollars token to integer cents at the ADAPTER BOUNDARY (C-5). A blank/
 * absent token → null (the line named no amount — NEVER 0). A PRESENT but garbage
 * token (a misread date, a unit suffix, $0) → null too, and the caller DROPS the row
 * with a reason rather than booking a $0/garbage evidence line: an adapter must never
 * emit a fabricated amount. toCentsStrict throws on garbage; we catch it here and
 * translate to "no usable amount" so a single bad cell never crashes a whole paste.
 * Returns { cents } on success, { cents: null } when absent, { reject: reason } when
 * a present value was unreadable (the dispatcher counts these as dropped rows).
 */
export function parseAmountAtBoundary(
  token: string | null | undefined
): { cents: number | null; reject?: string } {
  if (token == null) return { cents: null };
  const trimmed = String(token).trim();
  if (trimmed === "") return { cents: null }; // absent — named no amount
  try {
    return { cents: toCentsStrict(trimmed) };
  } catch (e) {
    if (e instanceof MoneyError) {
      return { cents: null, reject: `unreadable amount ${JSON.stringify(trimmed)}` };
    }
    throw e; // a non-money error is a real bug — let it surface
  }
}

/**
 * Normalize a loose date token to "YYYY-MM-DD", or null when absent/unparseable.
 * Accepts "8/22/2026", "08-22-2026", "2026-08-22", "8/22" (year defaulted to the
 * current UTC year). Total + never throws. A date is a DISPLAY/dedupe field on the
 * evidence, NOT a match signal, so an unreadable date is silently null (never a row
 * reject). Rejects impossible dates (2026-02-30) via a strict round-trip.
 */
export function parseDateAtBoundary(token: string | null | undefined): string | null {
  if (token == null) return null;
  const s = String(token).trim();
  if (s === "") return null;

  // ISO first: YYYY-MM-DD (optionally with a time we drop).
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return validCalendarDay(iso[1], iso[2], iso[3]);

  // US M/D[/Y] or M-D[-Y].
  const us = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/.exec(s);
  if (us) {
    const month = us[1].padStart(2, "0");
    const day = us[2].padStart(2, "0");
    let year = us[3];
    if (year == null) year = String(new Date().getUTCFullYear());
    else if (year.length === 2) year = `20${year}`;
    return validCalendarDay(year, month, day);
  }
  return null;
}

/** A real calendar day as "YYYY-MM-DD", or null (rejects 2026-13-40 etc. via an
 *  exact UTC round-trip — the reply-parse validatePromisedDate idiom). */
function validCalendarDay(year: string, month: string, day: string): string | null {
  const key = `${year}-${month}-${day}`;
  const parsed = new Date(`${key}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== key) return null;
  return key;
}
