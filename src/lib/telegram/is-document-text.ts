/**
 * STRICT heuristic gate: is a pasted Telegram text message clearly a DOCUMENT
 * (a rate-con / dispatch sheet the dispatcher meant to ingest), rather than a
 * command / natural-language message ("mark 1234 paid", "remind the broker about
 * load N, rate was $500", "did we get paid for the Memphis delivery")?
 *
 * Why strict-by-design: a FALSE POSITIVE here creates a LOAD — a money write —
 * out of what was meant as a command/question/forwarded note. That is far worse
 * than a false negative (the intent engine gives a confused reply, nothing is
 * written). So the gate fires ONLY when the text is unmistakably a document.
 *
 * The crux — why keyword-anywhere is NOT enough (and was replaced): a keyword
 * like "broker"/"delivery"/"carrier"/"miles" appears in ORDINARY dispatcher
 * prose ("remind the broker…", "the Memphis delivery", "paid the carrier"). A
 * keyword-anywhere signal + a named dollar amount (ubiquitous in such prose)
 * therefore mis-fired on reminders, payment questions, driver chat, and
 * forwarded broker emails — minting a Load from a message. The distinguishing
 * mark of a real rate-con / dispatch sheet is not that it MENTIONS these words
 * but that it is STRUCTURED as a form: "Label: value" lines (Origin: …,
 * Pickup: …, Rate: …, VIN: …, MC# …). Prose does not use labeled fields. So the
 * gate keys off labeled-field DENSITY, which prose does not have.
 *
 * PURE + zero server imports (C-8 safe): no db/with-org/qbo/pg here, so it can
 * be unit-tested exhaustively and imported from anywhere. Handlers wire it up.
 *
 * Fires only when ALL hold:
 *   1. length ≥ 200 chars (a command/question is short; a rate-con is long);
 *   2. does NOT start with "/" (slash-commands are handled before this);
 *   3. the text is STRUCTURED as a form, i.e. EITHER
 *        - ≥ 3 labeled document fields ("Origin:", "Pickup:", "Rate:", "MC#"…),
 *          which is unmistakable form structure on its own; OR
 *        - ≥ 2 labeled document fields AND a money/VIN token — the shorter
 *          address-block-style tender (fewer labels, but carries a rate/VIN).
 *
 * A dispatcher's PROSE — a reminder, a payment question, a status update, a
 * forwarded email pasted for discussion — has ZERO labeled fields (its keywords
 * live inside sentences, not at the head of "Label: value" lines), so it scores
 * 0 and never fires, no matter how much money or how many keywords it names.
 */

/** Minimum length before a paste is even a document candidate. */
export const MIN_DOCUMENT_LENGTH = 200;

/**
 * Labeled fields required to fire OUTRIGHT (structure alone is enough). A form
 * with this many "Label:" lines is unmistakably a document, money or not (a
 * genuine rate-con can omit the rate — it still has Origin/Destination/Pickup/…).
 */
export const REQUIRED_LABELS = 3;

/**
 * Labeled fields required when a money/VIN token is ALSO present. A shorter
 * address-block tender ("Origin: …\nDestination: …\nRate: $1,875") has fewer
 * labels but the rate/VIN corroborates it as a document.
 */
export const REQUIRED_LABELS_WITH_MONEY = 2;

/**
 * A money-like amount: an optional "$", then a number with either a thousands
 * group (1,234) or a decimal cents part (500.00). A BARE integer ("1234") is
 * deliberately NOT money here — a load/invoice NUMBER is a bare integer, and
 * counting it as money would let "mark 1234 paid" trip this signal. Requiring a
 * "$", a comma-group, or a ".dd" keeps a plain reference number from counting.
 * Money is only ever a CORROBORATING signal now (it never fires on its own).
 */
const MONEY_RE = /\$\s?\d[\d,]*(?:\.\d{1,2})?|\b\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\b|\b\d+\.\d{2}\b/;

/**
 * A VIN-shaped token: exactly 17 alnum chars excluding I/O/Q (VIN spec), on a
 * word boundary. Matches the app's canonical VIN shape (form-format.ts) but is
 * kept local so this module stays zero-import + purely lexical. Corroborating
 * only (like money) — a bare VIN in prose never fires on its own.
 */
const VIN_RE = /\b[A-HJ-NPR-Z0-9]{17}\b/i;

/**
 * A LABELED DOCUMENT FIELD at the head of a line: one of the rate-con / dispatch
 * field names, immediately followed by ":" or "#" (a form's "Origin:", "Rate:",
 * "MC#", "Load #"). ANCHORED to the start of a (trimmed) line — a keyword buried
 * inside a sentence ("remind the broker", "the Memphis delivery") is NOT a
 * labeled field and does NOT count. This anchoring is the whole precision win:
 * prose mentions these words mid-sentence; a form puts them at the label position.
 * Word-boundaried names so "Miles:" counts but a stray "smiles:" would not.
 */
const FIELD_LABEL_RE =
  /^\s*(?:pick[\s-]?up(?:\s*date|\s*window)?|delivery|deliver(?:y)?(?:\s*date)?|origin(?:\s*address)?|destination(?:\s*address)?|drop[\s-]?off|rate\s*con(?:firmation)?|(?:total\s*|agreed\s*|line\s*haul\s*|flat\s*)?rate|dispatch|broker|carrier|load(?:\s*(?:#|number|id))?|shipper|consignee|commodity|mc\s*#?|vin|weight|miles|vehicle|payment\s*terms|total|amount|equipment|trailer|po\s*#?)\s*[:#]/i;

/** How many lines head with a labeled document field (form structure). */
function countLabeledFields(text: string): number {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    if (FIELD_LABEL_RE.test(line)) n++;
  }
  return n;
}

/**
 * STRICT gate: true only when the pasted text is clearly a document to ingest.
 * See the module header for the full contract. A "/"-leading message is never a
 * document (slash-commands are handled before this ever runs), and short text is
 * never a document. Structure — labeled fields — is required; money/VIN are only
 * corroborating, never sufficient, so prose that merely names a dollar amount and
 * a logistics word never fires.
 */
export function isDocumentLikeText(text: string): boolean {
  if (typeof text !== "string") return false;
  if (text.startsWith("/")) return false;
  if (text.length < MIN_DOCUMENT_LENGTH) return false;

  const labels = countLabeledFields(text);
  if (labels >= REQUIRED_LABELS) return true;

  const hasMoneyOrVin = MONEY_RE.test(text) || VIN_RE.test(text);
  return labels >= REQUIRED_LABELS_WITH_MONEY && hasMoneyOrVin;
}
