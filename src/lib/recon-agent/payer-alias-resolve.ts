/**
 * Reconciliation agent — the PURE payer-alias helpers. No db/with-org/fetch (C-8): this
 * module is imported by the server matcher, the intake writer, AND the card UI's payload
 * types, so it must stay a zero-server-import leaf.
 *
 * WHY THIS EXISTS (recall audit 2026-08-05). 22 real payments ($10,285 over 36 days) were
 * refused because the payer NAME on the remittance is not the customer name in the book:
 * "TR EXPRESS INC" pays loads booked under "Auto Express TR Express"; "Cox Automotive" pays
 * Ready Logistics loads; "ACV Auctions, Inc." pays "ACV Transportation LLC". Signal 2 could
 * not confirm the broker, so every one of those payments went 'ambiguous' — and it recurs on
 * EVERY future payment from that payer, because the knowledge lived in a code constant
 * (normalize.ts PAYER_FAMILIES) that only a release could change.
 *
 * The fix has two halves, both here:
 *   1. applyPayerAliases — the RUNTIME resolution, fed by the CustomerPayerAlias TABLE. Same
 *      discipline expandPayerFamilies had (a key resolves to exactly ONE customer or to
 *      nothing): the DB's @@unique([orgId, normalizedKey]) prevents two stored winners, while
 *      seed rows are revalidated against the CURRENT direct-name namespace so a customer
 *      added after deployment cannot make an old family expansion ambiguous. Rows stay pinned
 *      to customerId, so a target rename still cannot unhook them (D-2026-0711-1).
 *   2. suggestPayerCustomer — a deterministic, PROPOSE-ONLY containment resolver. It never
 *      feeds evidence.customerId and never satisfies payerAgrees; its only effect is a
 *      SUGGESTION printed on an ambiguous card that a human accepts in one click (which is
 *      what writes the alias row). Two or more plausible customers → NO suggestion, ever.
 */
import { normalizePayerName, PAYER_FAMILIES } from "@/lib/recon-agent/normalize";

/** One alias row as the resolver consumes it (the DB select's shape, as DATA). */
export interface PayerAliasRow {
  normalizedKey: string;
  customerId: string;
  /** `seed` rows must remain compatible with the live family namespace; a human choice is
   *  explicit and therefore remains authoritative when a family has multiple customers. */
  source: "seed" | "human";
}

/** One customer as the resolver/suggester reads it (id + name only — no money, no PII). */
export interface CustomerForSuggest {
  id: string;
  name: string;
}

/**
 * The org's DIRECT payer-key → customerId map: every customer's own name, normalized. This is
 * the base every path starts from — the matcher overlays learned aliases on top of it, and the
 * seed plans against it UNoverlaid (so a family's ambiguity is judged on real customer names,
 * not on rows a previous seed pass wrote).
 *
 * First writer wins on a normalized-name collision (two spellings of one broker). The dedupe
 * @@unique(orgId, name) makes exact collisions impossible; a normalized collision is rare and
 * a human resolves the resulting ambiguous card either way.
 */
export function customerNameKeyMap(customers: readonly CustomerForSuggest[]): Map<string, string> {
  const byNameKey = new Map<string, string>();
  for (const c of customers) {
    const key = normalizePayerName(c.name);
    if (key && !byNameKey.has(key)) byNameKey.set(key, c.id);
  }
  return byNameKey;
}

/**
 * Overlay the org's learned aliases onto a normalized-customer-name → customerId map.
 *
 * DIRECT NAME ENTRIES ALWAYS WIN (never overwritten) — identical to the rule
 * expandPayerFamilies used: a payer string that IS a customer's own name resolves to that
 * customer, and an alias can only fill a key nothing else claims. So teaching an alias can
 * never re-point an existing, exactly-named broker at a different one.
 *
 * A unique index alone cannot preserve the old FAMILY ambiguity rule over time: an org can
 * seed COX → Ready Logistics and add a distinct Manheim customer tomorrow. For `seed` rows,
 * re-check every direct family member against the CURRENT Customer snapshot. The row remains
 * valid when zero family names remain (the target was merely renamed), or when every current
 * member still names the row's target. A different target or 2+ targets suppresses the seed
 * row. A later human link remains explicit and is not suppressed by family ambiguity.
 *
 * `byNameKey` must contain direct Customer names only on entry. We snapshot it before applying
 * rows so earlier aliases cannot masquerade as direct family members. Pure; mutates/returns it.
 */
export function applyPayerAliases(
  byNameKey: Map<string, string>,
  aliases: Iterable<PayerAliasRow>
): Map<string, string> {
  const directByNameKey = new Map(byNameKey);
  for (const alias of aliases) {
    if (!alias.normalizedKey || !alias.customerId) continue;
    if (alias.source === "seed") {
      const family = PAYER_FAMILIES.find((members) => members.includes(alias.normalizedKey));
      // A seed row whose originating fact was removed from the allowlist must stop resolving.
      if (!family) continue;
      const directFamilyCustomerIds = new Set<string>();
      for (const member of family) {
        const id = directByNameKey.get(member);
        if (id) directFamilyCustomerIds.add(id);
      }
      const stillUnambiguous =
        directFamilyCustomerIds.size === 0 ||
        (directFamilyCustomerIds.size === 1 && directFamilyCustomerIds.has(alias.customerId));
      if (!stillUnambiguous) continue;
    }
    if (byNameKey.has(alias.normalizedKey)) continue; // a real customer name wins
    byNameKey.set(alias.normalizedKey, alias.customerId);
  }
  return byNameKey;
}

/** One family entry the seed could not turn into rows, and exactly why. Reported, never
 *  guessed past: a payer whose family names no customer, or names TWO, is a human's call. */
export interface PayerFamilySkip {
  family: readonly string[];
  /** "no-customer" = not one member is a customer of this org (nothing to alias TO).
   *  "ambiguous"   = two or more members are DIFFERENT customers (which one is the payer?). */
  reason: "no-customer" | "ambiguous";
  /** The distinct customer ids the family reached (0 for no-customer, 2+ for ambiguous). */
  customerIds: string[];
}

/** The seed's plan for one org: the alias rows to write, and the families it refused. */
export interface PayerFamilySeedPlan {
  rows: { normalizedKey: string; customerId: string }[];
  skipped: PayerFamilySkip[];
}

/**
 * Translate the hand-curated code-side PAYER_FAMILIES constant into alias ROWS for one org,
 * by resolving each family's member names against that org's customers AT SEED TIME.
 *
 * This is the only place that EXPANDS PAYER_FAMILIES into rows. Runtime reads the constant only
 * to revalidate the provenance of already-stored `seed` rows against later Customer additions;
 * it never synthesizes an alias that is absent from the table. The constant therefore remains
 * a hand-curated allowlist of FACTS rather than a heuristic.
 *
 * It keeps the exact discipline the deleted `expandPayerFamilies` enforced: a family aliases
 * only when the org has EXACTLY ONE customer across all its members. Zero customers → nothing
 * to point at; two or more → the family cannot say which is the payer, so a human decides and
 * the seed reports the skip rather than picking. A member that IS a customer's own name is not
 * written as a row (it already resolves directly, and a row would be redundant data that a
 * later rename could contradict).
 *
 * Pure: takes the org's name-key → customerId map, returns a plan. The caller does the I/O.
 */
export function planPayerFamilySeed(byNameKey: ReadonlyMap<string, string>): PayerFamilySeedPlan {
  const rows: { normalizedKey: string; customerId: string }[] = [];
  const skipped: PayerFamilySkip[] = [];
  for (const family of PAYER_FAMILIES) {
    const ids = new Set<string>();
    for (const member of family) {
      const id = byNameKey.get(member);
      if (id) ids.add(id);
    }
    if (ids.size !== 1) {
      skipped.push({
        family,
        reason: ids.size === 0 ? "no-customer" : "ambiguous",
        customerIds: Array.from(ids),
      });
      continue;
    }
    const [only] = ids;
    for (const member of family) {
      if (byNameKey.has(member)) continue; // already resolves by the customer's own name
      rows.push({ normalizedKey: member, customerId: only });
    }
  }
  return { rows, skipped };
}

/**
 * Legal-entity suffix tokens, dropped wherever they appear (not just at the end, which is
 * all normalizePayerName strips). "TR EXPRESS INC" and "TR Express" must tokenize alike.
 */
const SUFFIX_TOKENS = new Set([
  "INC",
  "LLC",
  "CORP",
  "CORPORATION",
  "CO",
  "COMPANY",
  "LTD",
  "LP",
  "LLP",
]);

/**
 * INDUSTRY-GENERIC tokens. Every second car-hauling broker is an "Auto Express" or a
 * "… Transport LLC", so a containment hit carried ENTIRELY by these words is not evidence of
 * anything — it is the audit's own trap ("AUTO EXPRESS matches several express-named
 * customers"). A candidate must share at least one NON-generic token to be suggestible.
 * Deliberately a hand-listed closed set, never a frequency heuristic: a frequency rule would
 * change its own answers as the customer book grows, which is not a property a money-adjacent
 * suggestion may have.
 */
const GENERIC_TOKENS = new Set([
  "AUTO",
  "AUTOS",
  "AUTOMOTIVE",
  "CAR",
  "CARS",
  "CARRIER",
  "CARRIERS",
  "DISPATCH",
  "EXPRESS",
  "FREIGHT",
  "GROUP",
  "HAULING",
  "LOGISTIC",
  "LOGISTICS",
  "MOTOR",
  "MOTORS",
  "NETWORK",
  "SERVICE",
  "SERVICES",
  "SHIPPING",
  "SOLUTIONS",
  "TRANS",
  "TRANSPORT",
  "TRANSPORTATION",
  "TRUCKING",
  "USA",
]);

/**
 * Split a company name into comparable TOKENS: uppercase, split on anything that is not a
 * letter or digit, drop single-character fragments (initials/noise) and legal-entity words.
 * Deduped, order-insensitive — "TR Express" and "Express, TR" are the same company.
 *
 * NOTE this is deliberately NOT normalizePayerName: that one deletes whitespace, collapsing a
 * name to ONE opaque blob ("AUTOEXPRESSTREXPRESS"), which cannot express containment. Both
 * transforms are applied — tokens for the containment test, normalizePayerName for the KEY
 * the alias is stored under — so a suggestion and its learned alias always agree.
 */
export function payerTokens(raw: string | null | undefined): string[] {
  if (typeof raw !== "string") return [];
  const parts = raw
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length > 1 && !SUFFIX_TOKENS.has(t));
  return Array.from(new Set(parts));
}

/** A PROPOSE-ONLY payer suggestion: which customer a human would probably link this payer to,
 *  plus the exact key the one-click accept would learn. Never consumed by the matcher. */
export interface PayerSuggestion {
  /** normalizePayerName(payerLabel) — the alias key the accept path writes. */
  payerKey: string;
  customerId: string;
  /** The customer's name AT SUGGESTION TIME (display only; the alias pins the id). */
  customerName: string;
}

/**
 * Suggest the customer an unresolved payer label probably means, by strict token CONTAINMENT.
 *
 * The rule, in full (all must hold, else no suggestion):
 *   - the payer label and the customer name both tokenize to a non-empty set;
 *   - the SMALLER of the two token sets has at least TWO tokens. One shared word is how
 *     "COX" reaches every customer with Cox in the name — a single token is never enough;
 *   - that smaller set contains at least one NON-generic token (see GENERIC_TOKENS);
 *   - the smaller set is a SUBSET of the larger. Containment, not overlap: every significant
 *     word of the shorter name must appear in the longer one;
 *   - EXACTLY ONE customer in the org satisfies all of the above. Two or more → null, the
 *     same "ambiguity resolves to nothing" doctrine the matcher itself runs on.
 *
 * Returns null for anything else. Deterministic and pure — the same book of customers always
 * produces the same answer, which is what makes it safe to show a human as a pre-filled
 * choice. It is NOT a match: nothing here may reach evidence.customerId or payerAgrees.
 */
export function suggestPayerCustomer(
  payerLabel: string | null | undefined,
  customers: readonly CustomerForSuggest[]
): PayerSuggestion | null {
  const payerKey = normalizePayerName(payerLabel);
  if (payerKey === "") return null;
  const payerSet = new Set(payerTokens(payerLabel));
  if (payerSet.size === 0) return null;

  const hits: PayerSuggestion[] = [];
  for (const customer of customers) {
    const customerSet = new Set(payerTokens(customer.name));
    if (customerSet.size === 0) continue;
    const [smaller, larger] =
      payerSet.size <= customerSet.size ? [payerSet, customerSet] : [customerSet, payerSet];
    if (smaller.size < 2) continue; // one shared word is not evidence
    let significant = false;
    let contained = true;
    for (const token of smaller) {
      if (!larger.has(token)) {
        contained = false;
        break;
      }
      if (!GENERIC_TOKENS.has(token)) significant = true;
    }
    if (!contained || !significant) continue;
    hits.push({ payerKey, customerId: customer.id, customerName: customer.name });
    if (hits.length > 1) return null; // 2+ plausible customers → a human picks, we don't guess
  }
  return hits.length === 1 ? hits[0] : null;
}
