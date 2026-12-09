/**
 * Reconciliation agent — the identity constants + payload/fingerprint readers
 * that both payment matching (`./run.ts`, `./decide.ts`, `./gmail-message-intake.ts`,
 * `./gmail-review-surface.ts`, `@/lib/gmail/recon-bridge.ts`) and the Needs
 * Attention recon handlers (`@/lib/needs-attention/handlers/recon.ts`) need.
 *
 * PURE ON PURPOSE — mirrors `@/lib/verify-agent/constants.ts`'s split (Phase
 * 2A). Without it the module graph is a real runtime cycle: `run.ts` →
 * `needs-attention/project` → `needs-attention/registry` →
 * `handlers/recon` → `run.ts` (which imports `with-org` → `db` → `pg`), and
 * the registry builds its handler table at module load, so the cycle would
 * read `RECON_AGENT` while it is still in its temporal dead zone and fail
 * registration at boot.
 *
 * `./run.ts` re-exports every symbol below, so no existing importer changed.
 */
import type { MatchOutcome, MatchResult } from "@/lib/recon-agent/match";
import { normalizeRef } from "@/lib/recon-agent/normalize";

/** The legacy `AgentActionArchive.agent` namespace. Still the value the
 *  `AgentRun` liveness rows carry (owner ruling D9 deliberately does NOT rename
 *  `AgentRun`, because health is measured from it and a rename restarts the
 *  clock at zero), so it survives R11 as the RUN identity — not as a card
 *  identity. Cards are keyed by `RECON_SOURCE_AGENT` below. */
export const RECON_AGENT = "reconciliation";

/**
 * R11 — THE SPINE IDENTITY OF A RECON CARD.
 *
 * `InboxItem.sourceAgent` is an index COLUMN inside
 * `InboxItem_open_dedupe_unique`, not a predicate literal, so it is this
 * agent's whole dedupeKey NAMESPACE. It must equal the prefix
 * `inboxDedupeKey.recon` mints (`recon:v1:…`) — if the two drift, every card
 * this agent writes lands in a namespace no reader looks in and the partial
 * unique de-duplicates nothing. `producers.test.ts` pins the agreement.
 */
export const RECON_SOURCE_AGENT = "recon";

/** `InboxItem.sourceType` for a match-outcome card: the PaymentEvidence row it
 *  judges. Half of `InboxItem_open_source_unique`, which is why it is declared
 *  once here rather than typed at each of the producer's call sites. */
export const RECON_EVIDENCE_SOURCE_TYPE = "payment-evidence";

/** `InboxItem.sourceType` for a COLLECTION-FIRST needs-review card: the email
 *  itself. Distinct from the evidence source type on purpose — the two card
 *  families share an agent but never a source slot. */
export const RECON_MESSAGE_SOURCE_TYPE = "gmail-message";

/** entityType for every match-outcome recon card — the PaymentEvidence it
 *  judges (loose (type,id)). The needs-review surfacing cards use a DIFFERENT
 *  entityType (Document | GmailMessage) — see RECON_DOCUMENT_ENTITY_TYPE. */
export const RECON_ENTITY_TYPE = "PaymentEvidence";

/** Card open + terminal statuses (reuses the inbox's existing strings). REC-2's
 *  decide path adds the human-decision terminals: Approved (a recon_mark_paid
 *  booked or a recon_already_paid reference-enriched), Acknowledged (a
 *  short/over-pay archived — no money), Dismissed (any card rejected).
 *  Expired is the sweep/decide staleness terminal. All are in the inbox's
 *  LISTABLE_STATUSES so the Decided view can show them. */
export const RECON_OPEN_STATUS = "Proposed";
export const RECON_STATUS_EXPIRED = "Expired";
export const RECON_STATUS_APPROVED = "Approved";
export const RECON_STATUS_ACKNOWLEDGED = "Acknowledged";
export const RECON_STATUS_DISMISSED = "Dismissed";

/** PaymentEvidence.status vocabulary (comment-documented union — see schema). */
export const EVIDENCE_STATUS = {
  matched: "matched",
  unmatched: "unmatched",
  held: "held",
  consumed: "consumed",
  /** Human-classified evidence that is unrelated to Billing. */
  notBilling: "not_billing",
  /** A retained row whose original source cannot be opened or verified. It is
   * audit history, not active payment work, and can never book money. */
  sourceUnavailable: "source_unavailable",
} as const;

/**
 * The only evidence states from which a current, source-backed payment decision
 * may advance. Positive selection is deliberate: adding another terminal state
 * must fail closed at the money boundary instead of becoming bookable by
 * accident.
 */
export const ACTIVE_EVIDENCE_STATUSES = [
  EVIDENCE_STATUS.matched,
  EVIDENCE_STATUS.unmatched,
  EVIDENCE_STATUS.held,
] as const;

/** Intake methods that can support a payment decision when a durable source pointer is also
 * present. Method is provenance type, never proof by itself. `manual-paste` is retired. */
export const SOURCE_BACKED_EVIDENCE_METHODS = [
  "email",
  "email-attachment",
  "reply-claim",
] as const;

/** The recon actionType verbs (one per outcome). Namespaced so the inbox/decide
 *  layer can bound eligibility by string, and checkTypeForActionType can
 *  reverse it. */
export const RECON_ACTION_TYPE: Record<MatchOutcome, string> = {
  exact: "recon_mark_paid",
  "amount-mismatch": "recon_short_pay", // over-pay is disambiguated in the reason; both are amount exceptions
  "already-paid": "recon_already_paid",
  ambiguous: "recon_ambiguous",
  unmatched: "recon_unmatched",
};

/** All recon actionType strings — for reversing an AgentAction row back to its
 *  outcome and for over-pay's distinct verb. recon_over_pay is a SECOND
 *  string that also maps to the amount-mismatch outcome so an over-pay card
 *  reads distinctly in the inbox. */
export const RECON_ACTION_TYPES = [
  "recon_mark_paid",
  "recon_short_pay",
  "recon_over_pay",
  "recon_already_paid",
  "recon_ambiguous",
  "recon_unmatched",
  // A collected email whose blobs extracted NO evidence (adapters + fallback
  // yielded nothing) — surfaced as an explicit needs-review card referencing
  // the persisted raw email Document/GmailMessage, so the poller's
  // COLLECTION-FIRST invariant holds (zero silent drops). entityType is
  // "Document" (archived source) or "GmailMessage" (API ledger) — never
  // "PaymentEvidence" — there is no evidence row.
  "recon_needs_review",
] as const;

/** The needs-review card's actionType. Kept OUT of RECON_ACTION_TYPE (that map
 *  is per MatchOutcome — a needs-review card has no match outcome; it is
 *  created directly by the poller / OAuth-push bridge). */
export const RECON_NEEDS_REVIEW_ACTION = "recon_needs_review";
/** A resolved zero-yield card with one of these outcomes was reclassified as
 * non-payment mail. It is historical audit, not an expired review exception. */
export const RECON_NOISE_RESOLUTION_CODES = ["reclassified_noise", "noise_rules_tightened"] as const;
/** entityType for the archived-source surfacing path (the persisted raw email
 *  Document). recon-bridge.ts's OAuth-push equivalent uses "GmailMessage"
 *  instead — a sweep-visibility difference, not a projection-identity one
 *  (projection identity keys on AgentAction.id, never (entityType, entityId)). */
export const RECON_DOCUMENT_ENTITY_TYPE = "Document";

/** Map an outcome + evidence/gross to the concrete actionType, splitting the
 *  amount-mismatch outcome into short vs over by the amounts (distinct inbox
 *  verbs). Exported so the REC-2 decide-time re-derive computes the SAME verb
 *  the sweep would, to compare a live result against a card's stored
 *  actionType (decide.ts), and so the Needs Attention recon handlers can
 *  derive the same verb from a re-parsed payload without duplicating this
 *  rule (DEFECT_LOG C-17). */
export function actionTypeFor(result: MatchResult): string {
  if (result.outcome === "amount-mismatch") {
    const ev = result.evidenceAmountCents;
    const gross = result.grossRateCents;
    if (ev != null && gross != null && ev > gross) return "recon_over_pay";
    return "recon_short_pay";
  }
  return RECON_ACTION_TYPE[result.outcome];
}

/**
 * Low-information unmatched evidence belongs in Review, not Today's decision
 * lane. It remains `recon_unmatched`—the PaymentEvidence row and retry actions
 * are unchanged. This is a routing override only.
 */
export function reconPriorityTierOverride(result: MatchResult): "Review" | undefined {
  if (result.outcome !== "unmatched") return undefined;
  if (result.evidenceAmountCents === null || normalizeRef(result.claimedRef) === "") {
    return "Review";
  }
  return undefined;
}

/** Read the frozen fingerprint out of a stored payload, or null (never throws). */
export function readFingerprint(payload: string): string | null {
  try {
    const obj = JSON.parse(payload) as { fingerprint?: unknown };
    return typeof obj.fingerprint === "string" ? obj.fingerprint : null;
  } catch {
    return null;
  }
}
