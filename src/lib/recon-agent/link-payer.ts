/**
 * Reconciliation agent — the "link payer" decision (recall fix F3): the one-click that turns
 * a refused payment into knowledge the agent keeps.
 *
 * WHAT IT DOES. An ambiguous card whose payer did not resolve carries a PROPOSE-ONLY
 * suggestion ("this payer is probably <customer>"). Accepting it writes ONE CustomerPayerAlias
 * row inside the SAME transaction as the card's status flip, so the next payment from that
 * payer resolves without a human. That is the whole point of the fix: the class recurs on every
 * payment from that payer until an alias exists, so the alias must survive one human touch.
 *
 * WHAT IT DELIBERATELY DOES NOT DO — the money invariants, restated because this is the file
 * where they could be quietly broken:
 *   - It books NOTHING. No markPaidTx, no Financials write, no evidence consume. An alias
 *     changes which broker a payer STRING resolves to, which changes which CARD the next sweep
 *     cuts. Booking still requires a human approving a recon_mark_paid card whose three signals
 *     agree at live re-derive time (decide.ts, untouched by this).
 *   - It cannot resurrect the card it acts on. The card is EXPIRED, because its stated reason
 *     ("payer unresolved") is no longer true; the next sweep re-derives the evidence with the
 *     alias in place and proposes whatever the three signals now support. So the operator's
 *     second click is the ordinary, unchanged approve gate.
 *
 * SERVER-SIDE ENFORCEMENT (C-2). The client may send a customerId, but the server never trusts
 * it: it must either equal the card's OWN suggested customerId, or name a customer that exists
 * IN THIS ORG (read under withOrg, so RLS scopes it). Anything else is refused without a write.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { normalizePayerName } from "@/lib/recon-agent/normalize";
import {
  learnPayerAlias,
  lockPayerCustomerNamespace,
  loadPayerResolution,
  PAYER_ALIAS_SOURCE,
} from "@/lib/recon-agent/payer-alias-store";

/** The payer suggestion as it is stored in a recon card's payload (run.ts buildCardPayload). */
export interface CardPayerSuggestion {
  payerKey: string;
  customerId: string;
  customerName: string;
}

/** Read a card payload's `payerSuggestion` defensively. Returns null for legacy cards (the
 *  field predates nothing — every card written before this change omits it), a malformed
 *  blob, or any partially-shaped object. Never throws. */
export function readPayerSuggestion(payload: string | null | undefined): CardPayerSuggestion | null {
  if (typeof payload !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const raw = (parsed as { payerSuggestion?: unknown }).payerSuggestion;
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as { payerKey?: unknown; customerId?: unknown; customerName?: unknown };
  if (typeof s.payerKey !== "string" || s.payerKey === "") return null;
  if (typeof s.customerId !== "string" || s.customerId === "") return null;
  const customerName = typeof s.customerName === "string" ? s.customerName : "";
  return { payerKey: s.payerKey, customerId: s.customerId, customerName };
}

/** Read a card payload's raw `payerLabel` (the remittance's verbatim payer name). Used only
 *  to derive the alias KEY for a card that carries no suggestion but an explicit operator
 *  choice. Never throws; "" when absent/malformed. */
export function readPayerLabel(payload: string | null | undefined): string {
  if (typeof payload !== "string") return "";
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const label = (parsed as { payerLabel?: unknown }).payerLabel;
    return typeof label === "string" ? label : "";
  } catch {
    return "";
  }
}

/** The outcome of resolving WHICH customer a link-payer decision should teach. */
export type LinkTarget =
  | { ok: true; customerId: string; payerKey: string }
  /** The card carries no suggestion and the caller named no customer — nothing to learn. */
  | { ok: false; reason: "no_suggestion" }
  /** The caller named a customer that does not exist in this org (C-2: server-checked). */
  | { ok: false; reason: "unknown_customer" };

/**
 * Decide which customer to link, enforcing the authorization rule server-side.
 *
 * `chosenCustomerId` absent → the card's own suggestion (the one-click path).
 * `chosenCustomerId` present → an explicit operator choice.
 *
 * EITHER WAY the customer is confirmed to exist in THIS org before anything is written. The
 * org-scoped read is what makes an explicit choice safe (C-2) and what stops a stale suggestion
 * reaching a foreign-key violation; the alias's FK on (orgId, customerId) is the second,
 * database-level backstop.
 *
 * The KEY is always the card's suggested payerKey, or — for a card with no suggestion but an
 * explicit operator choice — the normalized form of the card's own payer label. It is never
 * taken from the request: a client-chosen key could teach an alias for a payer the card does
 * not concern (the storage-pointer IDOR shape).
 */
export async function resolveLinkTarget(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: {
    suggestion: CardPayerSuggestion | null;
    payerLabel: string | null;
    chosenCustomerId?: string | null;
  }
): Promise<LinkTarget> {
  const payerKey = input.suggestion?.payerKey ?? normalizePayerName(input.payerLabel);
  if (payerKey === "") return { ok: false, reason: "no_suggestion" };

  const chosen = input.chosenCustomerId?.trim() ?? "";
  const target = chosen === "" ? input.suggestion?.customerId : chosen;
  if (target == null || target === "") return { ok: false, reason: "no_suggestion" };

  // EVERY branch confirms the customer still exists in this org — including the card's own
  // suggestion. The suggestion is a FROZEN snapshot taken when the card was cut; a customer
  // merged or deleted between then and the click would otherwise reach the insert and raise a
  // foreign-key 23503. That throw rolls the whole decide tx back (card flip included — the
  // card stays Proposed), but it surfaces to the operator as an opaque 500 that names nothing.
  // Confirming first turns it into a clean 422 whose copy says what is actually wrong.
  const customer = await tx.customer.findFirst({ where: { id: target, orgId }, select: { id: true } });
  if (!customer) return { ok: false, reason: "unknown_customer" };
  return { ok: true, customerId: customer.id, payerKey };
}

/**
 * Take the namespace lock, then revalidate the frozen card/explicit target under that lock.
 *
 * resolveLinkTarget's first read gives callers a fast, clear refusal for an already-stale card,
 * but it cannot close the delete window by itself. If a Customer DELETE began after that read,
 * this lock waits for it to commit and the fresh READ COMMITTED statement returns false. If the
 * lock wins first, the delete waits until the decision transaction commits. Either ordering
 * therefore produces a truthful result without letting a foreign-key violation become a 500.
 */
export async function lockAndValidatePayerLinkTarget(
  tx: Prisma.TransactionClient,
  orgId: string,
  customerId: string
): Promise<boolean> {
  await lockPayerCustomerNamespace(tx);
  const customer = await tx.customer.findFirst({
    where: { id: customerId, orgId },
    select: { id: true },
  });
  return customer !== null;
}

/** Teach the alias for a resolved target. Thin wrapper so the decide path names the intent
 *  (and the "human" provenance + actor) in one call. Returns the store's LearnAliasOutcome —
 *  created / exists / conflict (the key is already taken by a DIFFERENT customer, which the
 *  caller must report truthfully rather than as a success). */
export async function linkPayerAlias(
  tx: Prisma.TransactionClient,
  orgId: string,
  target: { customerId: string; payerKey: string },
  actorUserId: string
) {
  // Serialize this resolver snapshot against EVERY Customer INSERT/UPDATE/DELETE, including
  // writes from ingestion jobs and maintenance scripts that do not know about payer aliases.
  // PostgreSQL DML takes ROW EXCLUSIVE; SHARE is compatible with other link-payer readers but
  // conflicts with that DML until this decision transaction commits. Without this lock, a
  // direct customer name could appear after the snapshot below and before the alias/audit
  // commit, making a returned `created` immediately false because direct names always win.
  // A per-key advisory lock would not be sufficient: every customer writer would also have to
  // participate, and this repository has several independent customer-write paths.
  await lockPayerCustomerNamespace(tx);

  // Report the EFFECTIVE resolver winner, not merely the alias-table row. A customer whose
  // own normalized name already owns this key wins over every alias in applyPayerAliases().
  // Without this check a stale card could create a shadowed alias to customer B, toast
  // "linked to B", and write that claim to the audit while runtime still resolves customer A
  // by direct name (C-7 fabricated success). No effective owner means the unique-index write
  // below remains the concurrency arbiter.
  const { byNameKey } = await loadPayerResolution(tx, orgId);
  const effectiveCustomerId = byNameKey.get(target.payerKey);
  if (effectiveCustomerId === target.customerId) return { result: "exists" } as const;
  if (effectiveCustomerId !== undefined) {
    return { result: "conflict", existingCustomerId: effectiveCustomerId } as const;
  }
  return learnPayerAlias(tx, orgId, {
    normalizedKey: target.payerKey,
    customerId: target.customerId,
    createdByUserId: actorUserId,
    source: PAYER_ALIAS_SOURCE.human,
  });
}
