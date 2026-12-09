/**
 * Golden corpus (PR-4) — the PII REDACTION pipeline. A PURE module (no db/fetch/LLM/
 * server imports) so it can run both at HARVEST time (redact a freshly-captured raw email
 * before it is committed as a fixture) AND inside the golden test's redaction-sanity check.
 *
 * THE CONTRACT (owner decision: PII-redacted real emails committed to the repo). Redaction
 * replaces the four PII shapes with STABLE placeholders while preserving EXACTLY the fields
 * the adapters read:
 *
 *   REPLACED (PII):
 *     - email addresses         → redacted-N@example.com   (stable per distinct address)
 *     - phone numbers           → 555-0100                 (a reserved non-routable range)
 *     - street addresses        → 100 Redacted St          (a house-number + street line)
 *     - person names            → JOHN_DOE_N               (stable per distinct name)
 *     - bank account numbers    → every digit zeroed       (a cheque's MICR line, "Account No. 3323821")
 *
 *   PRESERVED EXACTLY (adapter-load-bearing — NEVER touched):
 *     - every money amount       ($440.00, $1,600, US$11,675.00) — the settlement truth
 *     - every reference / order / bill / invoice number (002113-1, 15828098-T, #31422-09568)
 *     - VINs (17-char alphanumeric) — a match signal + audit datum
 *     - payer COMPANY names (Cox, ACV, Montway, Syngin, Acertus, Manheim, Roadana, TriumphPay,
 *       Ritchie Bros …) — the FORMAT SIGNATURE the adapters recognize, not PII
 *     - JKX Logistics (the OWNER's own business) — may stay per the spec
 *     - subject shapes, whitespace, table column alignment — the adapters are
 *       WHITESPACE-SENSITIVE (html-voucher pairs label/value lines; acv-voucher reads the
 *       LAST $-amount on a tab-aligned row), so redaction must be LENGTH/STRUCTURE-neutral
 *       on the lines that carry data.
 *
 * WHY ORDER MATTERS: emails are redacted BEFORE amounts/refs could be touched — but the
 * money/ref/VIN shapes overlap the phone shape (a 10-digit id vs a 10-digit phone) and the
 * address shape (a house number vs an order number). So the redactors are DELIBERATELY narrow
 * and applied in an order that protects the load-bearing tokens: emails first (they contain
 * no money), then phones (matched ONLY in a phone context — a "(", "Phone:", "P:", "Ph:",
 * "tel:", or a dash-grouped 3-3-4 — never a bare digit run that could be a ref/VIN), then
 * street-address LINES (matched by a leading house number + street-suffix word), then names
 * (matched only in signature/attribution contexts). Money, refs, and VINs are matched by NO
 * redactor, so they pass through verbatim.
 *
 * PROVEN SAFE: the harvest script (tmp-redact-golden.mts) asserts dispatchAdapters(raw) deep-
 * equals dispatchAdapters(redact(raw)) for every fixture — if a redaction changed any amount
 * or ref, the drafts would differ and the harvest fails. The committed fixtures are the
 * redact() output; the golden test's redaction-sanity block re-proves they are clean.
 */

/** A stable placeholder allocator: the same input string always maps to the same placeholder
 *  within one redaction pass, so "Joe Khan" appearing 3× becomes JOHN_DOE_1 all 3 times
 *  (structure-preserving, deterministic, reproducible). */
class StableMap {
  private readonly map = new Map<string, string>();
  private n = 0;
  constructor(private readonly make: (i: number) => string) {}
  get(key: string): string {
    const existing = this.map.get(key);
    if (existing) return existing;
    this.n += 1;
    const v = this.make(this.n);
    this.map.set(key, v);
    return v;
  }
}

/** An email address — replaced with redacted-N@example.com (stable per distinct address).
 *  Deliberately does NOT match a bare domain (montway.com) so payer company domains that are
 *  part of the format signature survive; only a full local@domain address is PII here. */
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/**
 * A US phone number in an UNAMBIGUOUS phone context only — never a bare digit run (which could
 * be a ref/VIN/order id). Contexts, each ending in a 3-3-4 / (3)3-4 / dotted grouping:
 *   - a "Phone:", "P:", "Ph:", "f:", "tel:", "Direct:", "Cell", "Ext" lead-in;
 *   - a parenthesized area code "(716)-431-3076" / "(877)558-3205";
 *   - a dash/space/dot-grouped 3-3-4 that is NOT preceded by a digit (so an order id can't
 *     be caught): "717-664-5738", "224.220.3710", "215-816-2097", "480-558-3200".
 * A 10-digit RUN with no separators is NOT matched (that shape is an order id / load id).
 */
const PHONE_LABELLED_RE =
  /((?:phone|tel|ph|fax|direct|cell|mobile|p|f)\s*[:.]?\s*)(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}(\s*(?:ext|x)\.?\s*\d+)?/gi;
const PHONE_GROUPED_RE = /(?<![\d-])\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?![\d-])/g;

/** Street-suffix words shared by the line and inline address matchers. */
const STREET_SUFFIX =
  "St|Street|Ave|Avenue|Dr|Drive|Rd|Road|Blvd|Boulevard|Ln|Lane|Way|Pl|Place|Ct|Court|Pkwy|Pike|Hwy|Highway|Terrace|Ter|Cir|Circle";

/** A street-address LINE: a leading house number then a street name ending in a common
 *  suffix, optionally with a unit. Whole-line so a data row ("7/8/2026  Bill #158…") is never
 *  caught (it doesn't start with a house number + street word). Replaced with a neutral line.
 *  The MULTILINE flag is intentionally OFF (see below) — this is applied per physical line. */
const STREET_LINE_RE = new RegExp(
  `^\\s*\\d{1,6}\\s+[A-Za-z0-9.\\s]+?\\b(?:${STREET_SUFFIX})\\b\\.?(?:\\s+(?:Apt|Ste|Suite|Unit|#)\\s*[\\w-]+)?\\s*$`,
  "i"
);

/** An INLINE street address ("1190 Lancaster Rd Manheim, PA 17545", "723 E Tallmadge Ave,
 *  Akron, OH 44310") — a house number + street + suffix, optionally followed by a city/ST/ZIP
 *  tail, appearing MID-LINE (Cox signatures put the address inline). Replaced with the neutral
 *  address. Guarded so it never eats a "Bill #<id>  <amount>" data row (those have no street
 *  suffix word) and never eats a VIN (17 alnum, no street suffix). */
const INLINE_ADDRESS_RE = new RegExp(
  // LEFT BOUNDARY (audit 2026-08-03 — a MEASURED corruption of money, the one thing this
  // module promises never to touch): the house number must not be the tail of a NUMBER. In
  // "Deposit Amount: 4,687.00 JKX LOGISTICS LLC 1661 Lincoln Hwy Langhorne, PA 19047" the
  // match used to start at the amount's own "00", because `[A-Za-z0-9.\s]{2,40}?` happily
  // spans the company name to reach "Hwy" — so the whole span from mid-amount to the ZIP was
  // replaced and "4,687.00" became "4,687.". The PAL remittance fixture was harvested with a
  // total that no longer footed, and only the line-sum guard caught it. A house number is
  // never preceded by a digit, a decimal point, or a thousands comma.
  `(?<![\\d.,])\\b\\d{1,6}\\s+[A-Za-z][A-Za-z0-9.\\s]{2,40}?\\b(?:${STREET_SUFFIX})\\b\\.?(?:,?\\s+[A-Za-z][A-Za-z.\\s]{1,20}?,?\\s+[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?`,
  "gi"
);

/** A "City, ST ZIP" tail on its own (an address line with no house number, e.g. "Phoenix, AZ
 *  85040", "Frederick, MD 21704", "Bordentown, NJ 08505"). Replaced with a neutral city/ST.
 *  ZIP-anchored so a phrase like "load, PA delivery" (no 5-digit ZIP) is never touched. */
const CITY_STATE_ZIP_RE = /\b[A-Z][A-Za-z.]+(?:\s+[A-Z][A-Za-z.]+)*,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/g;

/** A person-name signature LINE — a standalone "Firstname [M.] Lastname" (optionally with a
 *  leading ">" quote marker or trailing initial like "Angela H."), never mid-sentence prose.
 *  Not applied when the line is a company/city/role token (NON_NAME_LINE_RE). */
const SIGNATURE_NAME_LINE_RE =
  /^>?\s*[A-Z][a-z]+(?:\s+[A-Z]\.?)?(?:\s+[A-Z][a-z]+){0,2}(?:\s+[A-Z]\.?)?$/;
/** An explicit list of the corpus's real person FIRST/full names, redacted wherever they
 *  appear (prose, attributions, lone signature lines). These are the only person names in the
 *  captured set; an explicit allowlist is safer than a broad prose-name heuristic that could
 *  eat a company or city. Case-insensitive, word-boundary. Ordered longest-first so a full
 *  name is swapped before its bare first name. */
const KNOWN_PERSON_NAMES = [
  "Aryana Robles", "Robles, Aryana", "Katrina Randall", "Angela Humphrey", "Angela H.",
  "Jeffrey Vaneekhoven", "Sheree Stichler", "Victoria Blount", "VICTORIA BLOUNT",
  "Adriana Claus", "Sarah Harger", "Brin Baitman", "Joe Khan", "Jokhongir", "Nodir Kurbonov",
  "Aryana", "Robles", "Katrina", "Randall", "Jeffrey", "Vaneekhoven", "Sheree", "Stichler",
  "Adriana", "Humphrey", "Blount", "Harger", "Baitman", "Kylie", "Sheila",
];

/** Company / city / role tokens that a bare TitleCase line might be — these must NOT be
 *  redacted as person names (they are format signature or geography, not PII). */
const NON_NAME_LINE_RE =
  /\b(LLC|Inc|Corp|Company|Logistics|Transport|Transportation|Auto|Motors|Auction|Auctions|Bank|Dispatch|Team|Region|Specialist|Coordinator|Manager|Associate|Operations|Vehicle|Manheim|Syngin|Acertus|Montway|Roadana|Triumph|Cox|ACV|CarsArrive|Ritchie|Metro|Metroloads|Metrogistics|JKX|Silverado|Chevrolet|Ford|GMC|Lincoln|Mazda|Acura|Audi|Jeep|Mercedes|Nautilus|Express|Sierra|Hummer)\b/;

/** A cheque's MICR line: digits between the E-13B transit / amount / on-us / dash symbols
 *  (⑆ ⑇ ⑈ ⑉) — "⑈008663⑈⑆071000288⑆ 3323821" is the cheque number, the payer's routing number
 *  and its ACCOUNT number. A scanned cheque copy carries one (Miracle Auto cheque #8663, billing
 *  audit 2026-09-10), and nothing here used to touch it. Zeroed digit-for-digit (length-neutral);
 *  the cheque number the adapters read is printed elsewhere on the stub ("CHECK# 8663"). The run
 *  starts AT a symbol and never crosses a line, so an amount beside it ("$1,475.35 ⑈…") is safe. */
const MICR_RUN_RE = /[⑆⑇⑈⑉][\d \t⑆⑇⑈⑉-]*/g;
/** A LABELLED account number of 4+ unmasked digits, grouped or not ("Account No. 3323821",
 *  "Account number: 3830 2352 4811" — the bank statement's own format). A masked one ("····4811",
 *  "****5678") and a routing number (a public bank identifier, not PII) are left alone. */
const ACCOUNT_NUMBER_RE = /\b(acc(?:oun)?t\.?\s*(?:number|no\.?|#)?\s*[:#]?\s*)(\d{4,}(?:[ -]\d{4})*)/gi;
/** A person named in a document's "CREATED BY" field — a dealer cheque stub's "CREATED BY:
 *  CANDREWS". Only that field, and never a company/payer token ("Created by: Syngin"). */
const ATTRIBUTION_NAME_RE = /\b(created\s+by:?\s*)([A-Za-z][A-Za-z.'-]{1,30})\b/gi;

/**
 * Redact PII from a raw email blob. PURE + total. Preserves every money amount, reference/
 * order/bill/invoice number, VIN, payer company name, subject shape, and whitespace/table
 * structure; replaces emails, phones, street addresses, and person names with stable
 * placeholders. Idempotent on already-redacted text (the placeholders match none of the PII
 * regexes: redacted-N@example.com is left alone by re-running because... it WOULD re-match the
 * email regex — so redaction of an email maps example.com addresses to themselves via the
 * stable map seeding below).
 */
export function redactPii(raw: string): string {
  if (typeof raw !== "string" || raw === "") return "";

  const emails = new StableMap((i) => `redacted-${i}@example.com`);
  // Seed the identity mapping for already-redacted placeholders so redaction is IDEMPOTENT
  // (running redact twice is a no-op): a "redacted-3@example.com" maps to itself, and the
  // owner's own address stays a stable owner placeholder.
  const names = new StableMap((i) => `JOHN_DOE_${i}`);

  let out = raw;

  // 1) Emails first (they carry no money). An already-redacted placeholder maps to itself.
  out = out.replace(EMAIL_RE, (m) => {
    if (/^redacted-\d+@example\.com$/.test(m)) return m;
    return emails.get(m.toLowerCase());
  });

  // 2) Phones — labelled first (keeps the label), then bare grouped 3-3-4.
  out = out.replace(PHONE_LABELLED_RE, (_m, lead: string) => `${lead}555-0100`);
  out = out.replace(PHONE_GROUPED_RE, "555-0100");

  // 3) Inline street addresses ("1190 Lancaster Rd Manheim, PA 17545") and lone City/ST/ZIP
  //    tails ("Phoenix, AZ 85040") — BEFORE the whole-line street matcher so an inline one is
  //    handled first. Neither can eat a money/ref/VIN token (no street-suffix word / no ZIP in
  //    those). Applied to prose lines; the equivalence proof (harvest) guards adapter data rows.
  // DELIMITER-COUNT PRESERVING (2026-08-17): the replacement may not introduce a comma the
  // matched text did not have. A real Cox "Supplier Details Letter" is a CSV whose Invoice
  // Description cell reads "<VIN> From CRANBERRY TWP PA 16066 To NEW BRUNSWICK NJ 08901" — no
  // commas inside the cell. Substituting the comma-bearing placeholder added two delimiters,
  // shifted every later column, and turned a $550.00 row into a refless amount-less one: the
  // redaction changed what the adapters read, which is exactly what this module promises never
  // to do (the harvest equivalence check caught it and refused to write the fixture).
  const commaSafe = (matched: string, withComma: string, without: string) =>
    matched.includes(",") ? withComma : without;
  out = out.replace(INLINE_ADDRESS_RE, (m) =>
    commaSafe(m, "100 Redacted St, Redacted, ST 00000", "100 Redacted St Redacted ST 00000")
  );
  out = out.replace(CITY_STATE_ZIP_RE, (m) => commaSafe(m, "Redacted, ST 00000", "Redacted ST 00000"));

  // 4) Whole-line street addresses (house number + street suffix, no city tail).
  out = out
    .split("\n")
    .map((line) => (STREET_LINE_RE.test(line.trim()) ? "100 Redacted St" : line))
    .join("\n");

  // 4b) Bank account numbers — a cheque's MICR line and a labelled account number, every digit
  //     zeroed so the line keeps its shape.
  out = out.replace(MICR_RUN_RE, (m) => m.replace(/\d/g, "0"));
  out = out.replace(ACCOUNT_NUMBER_RE, (_m, lead: string, digits: string) => `${lead}${digits.replace(/\d/g, "0")}`);

  // 5) Known person names (explicit allowlist) — swapped everywhere they appear (prose,
  //    attributions, quoted lines), longest form first so "Aryana Robles" is handled before
  //    "Aryana". Each distinct name gets a stable JOHN_DOE_N.
  for (const name of KNOWN_PERSON_NAMES) {
    const re = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g");
    out = out.replace(re, () => names.get(name.toLowerCase().replace(/[^a-z]/g, "")));
  }

  // 5b) A person named in an attribution field ("CREATED BY: CANDREWS").
  out = out.replace(ATTRIBUTION_NAME_RE, (m, lead: string, who: string) =>
    NON_NAME_LINE_RE.test(who) ? m : `${lead}${names.get(who.toLowerCase())}`
  );

  // 6) Residual person-name signature lines (standalone TitleCase, not company/city/role).
  out = out
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (t.length === 0) return line;
      if (!SIGNATURE_NAME_LINE_RE.test(t)) return line;
      if (NON_NAME_LINE_RE.test(t)) return line; // company/vehicle/role/geography — keep
      if (/JOHN_DOE_\d+/.test(t)) return line; // already redacted above
      const lead = line.slice(0, line.length - line.trimStart().length);
      const quote = t.startsWith(">") ? "> " : "";
      const nameKey = t.replace(/^>\s*/, "");
      return `${lead}${quote}${names.get(nameKey.toLowerCase())}`;
    })
    .join("\n");

  return out;
}

/** The redaction-sanity assertions the golden test runs over EVERY committed fixture: no
 *  email address outside example.com, and no 10-digit phone pattern except the reserved
 *  555-01xx. Returns the list of violations (empty = clean). PURE. */
export interface RedactionViolation {
  kind: "email" | "phone" | "bank";
  match: string;
}

/** A non-example.com email anywhere in the text is a redaction leak. */
const NON_EXAMPLE_EMAIL_RE =
  /\b[A-Za-z0-9._%+-]+@(?!example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
/** A grouped 10-digit phone (3-3-4 with separators) that is NOT the reserved 555-01xx. A bare
 *  digit run is NOT a phone (it is a ref/VIN/order id) and is intentionally not flagged. */
const REAL_PHONE_RE = /(?<![\d-])\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?![\d-])/g;

export function findRedactionViolations(text: string): RedactionViolation[] {
  const violations: RedactionViolation[] = [];
  for (const m of text.matchAll(NON_EXAMPLE_EMAIL_RE)) {
    violations.push({ kind: "email", match: m[0] });
  }
  for (const m of text.matchAll(REAL_PHONE_RE)) {
    // 555-0100 (the reserved placeholder) is allowed; 555-01xx generally is reserved.
    const digits = m[0].replace(/\D/g, "");
    if (/^555?01\d\d$/.test(digits.slice(-7)) || digits.slice(-7).startsWith("5550")) continue;
    if (digits.includes("5550100")) continue;
    violations.push({ kind: "phone", match: m[0] });
  }
  // A MICR run or a labelled account number that still carries a non-zero digit.
  for (const m of text.matchAll(MICR_RUN_RE)) {
    if (/[1-9]/.test(m[0])) violations.push({ kind: "bank", match: m[0].trim() });
  }
  for (const m of text.matchAll(ACCOUNT_NUMBER_RE)) {
    if (/[1-9]/.test(m[2])) violations.push({ kind: "bank", match: m[0] });
  }
  return violations;
}
