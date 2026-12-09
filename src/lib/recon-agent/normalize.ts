/**
 * Reconciliation agent (REC-1) — the PURE normalizers. No db/with-org/fetch: this
 * module is DETERMINISTIC CODE the adapters, the matcher, and the intake dedupe all
 * key on. Every rule below encodes an audit-hard-won lesson from the roadmap doc
 * (docs/billing-reconciliation-and-agent-roadmap-2026-07-06.md §2/§3, L2).
 *
 * WHY normalization at all (L2 — "the join key is dirty; match on three signals"):
 * load ids collide and MUTATE across payers. Manheim/Syngin prepend "10" to the
 * broker order id; RPM uses a dashed "31528-71487"; a remittance may print a bare
 * "#575115856". Matching on the raw text produced FALSE hits. So a ref is reduced to
 * a canonical KEY here, and the matcher compares keys — never raw text.
 *
 * These are string transforms only; no money, no dates. money.ts owns cents.
 */

/**
 * The Manheim/Syngin "10"-prefix. Both payers prepend a literal "10" to the broker's
 * order id on their remittance ("10575115856" for order "575115856"), so the SAME
 * underlying load appears under two ids. normalizeRef strips ONE leading "10" so the
 * two forms collapse to the same key.
 *
 * WHY exactly-one-"10" and length-gated (see normalizeRef): a blanket "strip every
 * leading 10" would mangle a legitimately-"10…"-prefixed order that ISN'T a Manheim
 * pad (e.g. a real order "10203"), and could recurse ("101…" → "1…"). The rule the
 * audit actually found: the pad is a 2-char "10" in FRONT of an id that is itself
 * long enough to be a real order number — so we strip it only when the remaining
 * digits are still a substantial id (>= MIN_UNPADDED_LEN), keeping short "10xxx"
 * numbers intact.
 */
const MANHEIM_PAD = "10";

/**
 * Minimum length of the digits that REMAIN after stripping the "10" pad, for the
 * strip to apply. "10575115856" → "575115856" (9 digits ≥ 6 → strip). A short id
 * like "10234" → remaining "234" (3 < 6 → keep "10234" untouched). Chosen so a real
 * Manheim/Syngin order id (the audit's were 9-digit) collapses while a genuinely
 * small "10…" order is left alone (under-strip discipline — when in doubt, keep the
 * id whole; an over-strip would fabricate a false ref collision, the L2 trap).
 */
const MIN_UNPADDED_LEN = 6;

/**
 * Canonicalize a payer's claimed reference into the match KEY. Total + never throws;
 * a null/blank/garbage input yields "" (the empty key — the matcher treats "" as
 * "no usable ref", never a hit). Rules, in order:
 *   1. Uppercase, strip a single leading "#", strip ALL whitespace.
 *   2. RPM dash form ("31528-71487") is KEPT INTACT — the dash is part of RPM's id,
 *      not noise; stripping it would collide two different RPM refs.
 *   3. Manheim/Syngin "10"-prefix equivalence: a PURELY-NUMERIC key that starts with
 *      "10" AND whose remainder is ≥ MIN_UNPADDED_LEN digits has the "10" stripped,
 *      so "10575115856" and "575115856" produce the SAME key. Applied ONCE (not
 *      recursively) and NOT to dashed/alphanumeric refs (RPM/others are untouched).
 */
export function normalizeRef(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  // Step 1: uppercase, drop a single leading "#", remove all internal whitespace.
  let key = raw.toUpperCase().replace(/\s+/g, "");
  if (key.startsWith("#")) key = key.slice(1);
  if (key.length === 0) return "";

  // Step 2b — ACV bill-suffix equivalence: ACV prints a bill as "<loadNumber>-T"
  // ("Bill #15751635-T" for load "15751635" — prod 2026-07-10: the llm-fallback
  // extracted both lines of an ACV voucher perfectly and the match still failed on
  // this one suffix). Strip a single trailing "-T" when what remains is a
  // substantial purely-numeric id (same under-strip length gate as the "10" rule).
  // RPM's dashed NUMERIC-NUMERIC refs ("31528-71487") never match this shape — the
  // suffix there is digits, not the letter T.
  const acvBill = /^(\d+)-T$/.exec(key);
  if (acvBill && acvBill[1].length >= MIN_UNPADDED_LEN) {
    key = acvBill[1];
  }

  // Step 2c — ZERO-PAD equivalence (audit 2026-08-03). Syngin prints its order as "10"+id
  // ("10397324") while we store the SAME order zero-padded ("00397324"). The "10"-strip below
  // reduces Syngin's form to "397324", but our stored form kept its zeros, so the two keys
  // never met and 24 real payments ($16,200) matched nothing. Stripping leading zeros here
  // collapses both onto "397324" as the MATCH KEY.
  //
  // NOTE: collapsing the KEY is necessary but not sufficient for the matcher to actually find
  // the row — the DB prefilter queries `loadNumber IN (...)` against the RAW stored value
  // ("00397324"), not the key, so the candidate set built from this key must ALSO include the
  // zero-padded raw forms or the row is never fetched for the JS re-confirmation below to see.
  // That candidate expansion lives in expandRawRefCandidates() in this file — normalizeRef alone
  // reaching the right key is invisible to the matcher without it (the 2026-08-03 defect: this
  // rule shipped and was unit-tested here, but the prefilter call sites were never updated).
  //
  // Same under-strip discipline as the "10" rule: PURELY-NUMERIC keys only (so Montway's
  // "002113-1" — dashed, and whose leading zeros are part of the id — is untouched, per the
  // standing regression test), and only when what REMAINS is still a substantial id. Applied
  // BEFORE the "10" rule and never re-applied after it, so an id that legitimately begins
  // "10" keeps today's behavior exactly.
  if (/^\d+$/.test(key) && key.startsWith("0")) {
    const unpadded = key.replace(/^0+/, "");
    if (unpadded.length >= MIN_UNPADDED_LEN) key = unpadded;
  }

  // Step 3 applies ONLY to a purely-numeric key (RPM's dashed / any alphanumeric ref
  // is left exactly as-is — step 2). A dash or any non-digit char disqualifies the
  // "10"-strip so RPM "31528-71487" and lettered refs never get mangled.
  if (/^\d+$/.test(key) && key.startsWith(MANHEIM_PAD)) {
    const remainder = key.slice(MANHEIM_PAD.length);
    if (remainder.length >= MIN_UNPADDED_LEN) return remainder;
  }
  return key;
}

/**
 * Ceiling on a zero-padded candidate's TOTAL digit width. Reuses the same "6-11 digits" shape
 * this codebase already treats as a plausible order/load id everywhere else it scans free text
 * for one (refTokens' `\b\d{6,11}\b` in shadow.ts / agent-intake.ts) — so padding never invents
 * a width outside what the rest of the pipeline already recognizes as load-id-shaped. Picking
 * the codebase's OWN existing convention, rather than "the audit's 24 loads were 8 digits", is
 * the point: hardcoding today's observed width is exactly how the zero-pad key rule (Step 2c)
 * shipped without reaching the prefilter — a width guess that doesn't match the NEXT org's
 * padding convention would silently keep failing, which is this defect class, not a fix for it.
 */
const MAX_CANDIDATE_WIDTH = 11;

/**
 * Expand an ALREADY-NORMALIZED match key (normalizeRef's output) into the bounded family of RAW
 * STORED forms a Load.loadNumber might actually hold, for the matcher's DB prefilter (run.ts /
 * shadow.ts / agent-intake.ts all call this — ONE place instead of the three drifting copies
 * that let the 2026-08-03 defect ship).
 *
 * WHY this is safe to over-include (run.ts's own words, unchanged): "these are PREFILTER OR
 * arms; JS re-confirms with normalizeRef, so they never decide a match." A few extra indexed
 * rows cost nothing; a missing candidate silently drops a real payment — the exact defect this
 * closes (Step 2c's zero-pad key collapse reached "397324" but the prefilter never queried
 * "00397324", so 24 Syngin payments worth $16,200 stayed 'unmatched' though normalizeRef itself
 * was already correct).
 *
 * Returns the key itself, plus (for a purely-numeric key only — dashed/alphanumeric refs like
 * RPM's "31528-71487" are returned unexpanded, same under-strip discipline as normalizeRef):
 *   - the Manheim/Syngin literal "10"-pad ("10"+key) — their remittance's own on-the-wire form.
 *   - zero-padded forms of the bare key (1..N leading zeros), N bounded by
 *     MAX_CANDIDATE_WIDTH so a 6-digit key yields 5 padded variants (widths 7..11), a 9-digit
 *     key yields 2, and an 11-digit key (already at the ceiling) yields 0 — bounded and cheap,
 *     not a single hardcoded width.
 *
 * Deliberately NOT combined ("10"+zero-padded, e.g. "0010397324"): no observed stored load
 * carries BOTH the "10" prefix and extra zeros (the audit's 24 zero-padded loads carry no "10";
 * the historically-known "10"-prefixed loads carry no extra zeros), and if that hypothetical
 * shape ever showed up as an EVIDENCE-side claimed ref, normalizeRef's own Step 2c (which runs
 * BEFORE the "10"-strip) already collapses it to the same key today — so guessing it here on the
 * stored-DB side would double the candidate set for a shape with zero measured need.
 */
export function expandRawRefCandidates(key: string): string[] {
  if (key === "") return [];
  const out = new Set<string>([key]);
  if (!/^\d+$/.test(key)) return Array.from(out); // dashed/alphanumeric — no widths to guess
  out.add(`${MANHEIM_PAD}${key}`); // "10"+key — Manheim/Syngin's own literal on-the-wire pad
  for (let width = key.length + 1; width <= MAX_CANDIDATE_WIDTH; width++) {
    out.add(key.padStart(width, "0"));
  }
  return Array.from(out);
}

/**
 * The one raw-column prefilter shape used by every reconciliation candidate
 * gatherer. Canonical references are uppercase, but legacy/imported
 * Load.loadNumber and Order.externalOrderId values are not normalized on
 * write. PostgreSQL must therefore gather case-insensitively; the pure matcher
 * still re-confirms normalizeRef equality before any result can become exact.
 *
 * Kept Prisma-free so normalize.ts remains safe for client/shared imports.
 */
export function caseInsensitiveRefFilter(values: Iterable<string>): {
  in: string[];
  mode: "insensitive";
} {
  return { in: Array.from(values), mode: "insensitive" };
}

/**
 * A 17-character VIN in canonical shape: exactly 17 chars, letters+digits only, and NONE
 * of I/O/Q (the ISO-3779 forbidden letters, which never appear in a real VIN — a "0/O"
 * confusion is why they're excluded). Used by the matcher's VIN path (PR #223): a Manheim
 * remittance sometimes carries a VIN as its claimed reference (e.g. "KM8KNDDFXRU281788")
 * instead of an order id, and loads store the VIN in Load.vin, so a VIN-shaped normalized
 * ref is ALSO tried against loads by exact VIN.
 *
 * Input is a normalized ref (already uppercased + whitespace-stripped by normalizeRef).
 * Total + never throws; a null/non-17-char/forbidden-letter input yields false so a plain
 * order id (which is shorter, or numeric) is never mistaken for a VIN.
 */
export function isVinShape(ref: string | null | undefined): boolean {
  if (typeof ref !== "string") return false;
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(ref);
}

/**
 * Payer-name normalization for matching a Customer row. Uppercase, strip a
 * conservative set of legal-entity suffixes + all-punctuation/whitespace, so
 * "Manheim, Inc." / "MANHEIM INC" / "Manheim" collapse to the same key. Total +
 * never throws; a null/blank input yields "". This is a MATCH key, never stored —
 * the raw payerLabel is preserved on the evidence row for display/audit.
 *
 * Deliberately conservative (L2 discipline): it removes only obvious corporate noise
 * (punctuation, whitespace, the common Inc/LLC/Corp/Co/Ltd/Company suffixes). It does
 * NOT do fuzzy/edit-distance matching — a near-miss payer stays UNRESOLVED (→ the
 * matcher yields "ambiguous", a human decides), because a wrong auto-resolve on
 * signal-2 is exactly the id-reused-across-brokers false hit the audit warns about.
 */
export function normalizePayerName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  let key = raw.toUpperCase();
  // Drop trailing legal-entity suffixes (with or without a preceding comma/period).
  // Applied repeatedly so "ACME CO., LLC" → "ACME". Anchored to the END only.
  const SUFFIX = /[\s,.]+(INC|LLC|L\.?L\.?C|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP)\.?$/;
  let prev: string;
  do {
    prev = key;
    key = key.replace(SUFFIX, "");
  } while (key !== prev);
  // Strip everything that isn't a letter or digit (punctuation, whitespace, &, -).
  key = key.replace(/[^A-Z0-9]/g, "");
  return key;
}

/**
 * Corporate payer FAMILIES — an EXPLICIT allowlist, never fuzzy (same doctrine as
 * normalizePayerName: a wrong auto-resolve on signal-2 is the id-reused-across-brokers
 * false hit the audit warns about, so membership is hand-curated facts only).
 *
 * Cox Automotive is the parent company of Ready Logistics (owner-stated 2026-07-10)
 * and Manheim (public record) — a remittance naming any of these may pay for a load
 * brokered under another. Members are normalizePayerName() OUTPUT keys.
 *
 * CarsArrive and Central Dispatch are ALSO Cox-owned but deliberately EXCLUDED until
 * the owner confirms payments for those loads actually come from Cox — Central
 * Dispatch is a marketplace where the shipper usually pays, and a wrong family
 * member creates false payer confirms on reused load ids.
 */
export const PAYER_FAMILIES: ReadonlyArray<ReadonlyArray<string>> = [
  // NOTE: members must be normalizePayerName() OUTPUTS — it strips Inc/LLC/etc.,
  // so "Cox Auto Inc" keys as COXAUTO (never COXAUTOINC).
  // MANHEIMUS added 2026-08-18 (bank cross-verification): BofA prints ACH originator
  // names TRUNCATED — Manheim's ACH signs "MANHEIM US" — so the bank channel could
  // never resolve the payer. Hand-curated truncation, same doctrine as the Beacon typo.
  ["COXAUTOMOTIVE", "COXAUTO", "COX", "READYLOGISTICS", "MANHEIM", "MANHEIMUS"],
  // Same-entity NAME aliases (not a corporate family, same mechanism): the TMS customer
  // is "ACV" while ACV's remittances sign "ACV Auctions, Inc." — prod 2026-07-10: two
  // vouchers sat ambiguous with ref+amount green and payer "unresolved" on exactly this.
  // ACVTRANSPORTATION added 2026-07-11: the dedupe merge renamed the TMS customer to its
  // official "ACV Transportation LLC", whose key is the UNABBREVIATED form — without it the
  // family no longer reaches the customer and ACV remittances go payer-unresolved again.
  ["ACVAUCTIONS", "ACV", "ACVTRANSPORT", "ACVTRANSPORTATION"],
  // Syngin same-entity alias (audit 2026-08-03): the syngin-vendpymt adapter labels its rows
  // "Syngin" while the TMS customer is "Syngin Technology" — SYNGIN vs SYNGINTECHNOLOGY, so
  // signal 2 could never confirm the payer. Invisible until now: the bulk-mail gate meant not
  // one Syngin remittance had ever reached the matcher. With the gate fixed, this alone left
  // 250 real remittance lines stuck at 'ambiguous' (payer unresolved), unable to book.
  // SYNGINTECHNOLOG added 2026-08-18 (bank cross-verification): BofA truncates the ACH
  // originator to "Syngin Technolog" (15-char field), a key no customer name produces.
  ["SYNGIN", "SYNGINTECHNOLOGY", "SYNGINTECHNOLOG"],
  // CarsArrive same-entity alias (audit 2026-08-03): the html-voucher adapter labels
  // "CarsArrive"; the TMS customer is "Carsarrive Network Inc." → CARSARRIVENETWORK. A NAME
  // alias only — deliberately NOT joining the Cox corporate family above, which stays
  // owner-gated for exactly the reason documented there.
  ["CARSARRIVE", "CARSARRIVENETWORK"],
  // PAL / Preowned same-entity alias (owner-confirmed 2026-08-03): the TMS carries this one
  // broker under THREE customer records — "PAL", "Preowned", and "Preowned Auto Logistics,
  // Inc." — and their ACH signs "Preowned Auto". Without the alias a remittance resolves to at
  // most one of the three and the other two go payer-unresolved. ("Joes Preowned Autos" is a
  // DIFFERENT company and is deliberately not a member — its key is JOESPREOWNEDAUTOS.)
  ["PAL", "PREOWNED", "PREOWNEDAUTOLOGISTICS", "PREOWNEDAUTO"],
  // ACERTUS rebrand alias (precision-v2): "MetroGistics" is ACERTUS's PRE-REBRAND name
  // (public record) — live held rows sign "Metrogistics" for ACERTUS order ids, and the
  // ACERTUS confirmation adapter labels "Acertus". Same-entity alias so either name resolves
  // to the org's single ACERTUS/MetroGistics customer.
  ["ACERTUS", "METROGISTICS"],
  // Beacon Shipping Logistics template TYPO alias (precision-v2): their own remittance
  // template mis-spells "Logistics" as "Logitics", so the same broker signs two normalized
  // keys. Same-entity alias (never fuzzy — this is a hand-curated known typo).
  ["BEACONSHIPPINGLOGISTICS", "BEACONSHIPPINGLOGITICS"],
  // Carmoto spelling alias (owner-confirmed 2026-07-11): the TMS customer is "Carmoto"
  // while their remittances sign "CAROMOTO LLC" — same company, two spellings (a live
  // held $500 card sat on exactly this). Same-entity alias, hand-curated.
  ["CARMOTO", "CAROMOTO"],
];

/* NOTE (recall fix F3, 2026-08-06): the runtime EXPANSION that used to live here —
 * `expandPayerFamilies(byNameKey)` — IS GONE. Payer aliases are DATA (the
 * CustomerPayerAlias table), resolved by payer-alias-store.ts's loadPayerResolution and
 * applied by payer-alias-resolve.ts's applyPayerAliases. The reason is D-2026-0711-1: this
 * array keys on the normalized form of a customer's NAME, so a customer rename silently
 * unhooked the alias and a live payer went unresolved again; a row pinned to customerId
 * cannot. planPayerFamilySeed() translates this array into rows per org. Runtime consults it
 * only to revalidate an existing `seed` row when the live Customer namespace later gains a
 * second family member; it never creates an alias absent from the table. */
