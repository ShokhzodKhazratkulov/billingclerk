/**
 * AR-agent — the action vocabulary and the stored-draft parser.
 *
 * EXTRACTED FROM execute.ts (R2 fix, H-Δ1) to break a hard import cycle. Once
 * finalizeSend + reconcileSendingActions moved to finalize.ts, that module needed
 * `parseDunningPayload` / `AR_AGENT` / `DunningPayload` while execute.ts needed
 * `finalizeSend` / `CoveredInvoice` back — a cycle that may resolve under ESM and
 * break under Turbopack, with tsc and vitest green the whole way (C-8 adjacent:
 * `npm run build` is the only gate that catches it). This module is the shared
 * leaf both sides depend on, so neither depends on the other.
 *
 * execute.ts RE-EXPORTS every name below, so every existing importer (run.ts,
 * agent-callbacks.ts, the routes, the tests) keeps compiling untouched.
 */
import type { DunningLevel } from "@/lib/ar-agent/templates";
import type { DunningContext, DunningOverrides } from "@/lib/ar-agent/templates";

// The channel union lives in outcome.ts (zero imports, client-safe) so the client
// components and the server writers share ONE definition. Re-exported here for
// the importers that have always taken it from this vocabulary module.
export type { DunningChannel } from "@/lib/ar-agent/outcome";

/**
 * The agent namespace (AgentAction.agent) + action verbs (AgentAction.actionType).
 * Levels 1-3 are broker emails → "send-dunning-email"; level 4 is an internal
 * call flag → "flag-for-call" (the schema comment's own example vocabulary). The
 * split lets the cron's auto-execute query bound eligibility IN THE DATABASE
 * (adversarial fix 4): level-4 rows are excluded by actionType, so a backlog of
 * call flags can never starve emailable proposals out of the bounded fetch.
 */
/** The legacy `AgentActionArchive.agent` namespace, which is ALSO the value this
 *  agent's `AgentRun` liveness rows carry. `AgentRun` is deliberately NOT
 *  renamed by R11 (owner ruling D9), so this constant survives as the RUN
 *  identity. Cards are keyed by `AR_SOURCE_AGENT`. */
export const AR_AGENT = "ar-collections";
export const ACTION_SEND_DUNNING = "send-dunning-email";
export const ACTION_FLAG_CALL = "flag-for-call";

/**
 * R11 — THE SPINE IDENTITY OF AN AR CARD. `InboxItem.sourceAgent` is an index
 * COLUMN inside `InboxItem_open_dedupe_unique`, so it is this agent's whole
 * dedupeKey namespace and must equal the prefix `inboxDedupeKey.arDunning` /
 * `.arReply` mint (`ar:v1:…`). `producers.test.ts` pins the agreement.
 */
export const AR_SOURCE_AGENT = "ar";

/** `InboxItem.sourceType` for an outbound dunning draft: the REPRESENTATIVE
 *  invoice (`DunningPayload.financialsId`). One open draft per invoice — the
 *  contract's §4 rule that a draft is priced by ITS invoice, expressed as a
 *  source slot rather than only as a pricing convention. */
export const AR_DUNNING_SOURCE_TYPE = "financials";

/** `InboxItem.sourceType` for an inbound broker reply: the `BrokerReply` row. */
export const AR_REPLY_SOURCE_TYPE = "broker-reply";

/**
 * The serialized draft an AgentAction carries (AgentAction.payload JSON). CONSOLIDATED
 * grain (owner-approved): ONE payload per BROKER, not per invoice. It holds the FULL
 * DunningContext (broker name, the covered invoices[] each with integer cents, the
 * summed totalCents, the MAX level) plus the rendered subject/body so the Inbox shows
 * exactly what will send and the executor re-renders/edits deterministically.
 *
 * `customerId` is the primary routing key (the AgentAction is entityType "Customer",
 * entityId customerId). `level` is the broker proposal's MAX level (=== context.level,
 * invariant below). `financialsId` is a REPRESENTATIVE covered invoice (the first
 * item) kept for the DunningEvent audit-log's entityId + backward-compat; the executor
 * fans events out over EVERY context.items[].financialsId, never just this one.
 */
export interface DunningPayload {
  /** Representative covered invoice (context.items[0].financialsId) — audit entityId +
   *  back-compat. The executor writes an event per context.items[].financialsId. */
  financialsId: string;
  customerId: string;
  level: DunningLevel;
  /** The template context: broker name, org name, the covered invoices[] (integer
   *  cents each), summed totalCents, MAX level. */
  context: DunningContext;
  /** Rendered at propose time; re-rendered on Edit. subject+body a human can review. */
  subject: string;
  body: string;
  /**
   * The human-editable overrides (safe-edit feature) — prose/subject ONLY, applied
   * via the decide route's strict editedPayload whitelist. The subject/body above are
   * the RENDERED result of applying these over the stored context, but we persist the
   * raw overrides too so the edit surface can re-prefill and re-render deterministically.
   * The CANONICAL INVOICE TABLE is machine-rendered from context regardless of these —
   * prose can never touch a money number, the level, or the recipient. `note` is the
   * legacy attributed-prose field (kept for back-compat; also carried inside overrides).
   */
  note?: string;
  overrides?: DunningOverrides;
  /**
   * R2 fix — the DISPATCH RECORD, written by the claim tx and NEVER re-derived.
   * It freezes the branch, the recipient, the requestId, the mailbox, the
   * authorizing actor and the payload hash at the instant the row flipped to
   * "Sending", so the recovery path (finalize.ts's reconcileSendingActions) reads
   * evidence instead of re-resolving the customer. That re-resolution is the
   * measured §3.2 inverse fabrication: a broker email removed between execute and
   * recovery rewrote a real send as a skip.
   *
   * Typed as `unknown` here so this module stays free of send-dispatch.ts (which
   * is server-only and imports the Gmail substrate). parseDispatchRecord in
   * send-dispatch.ts is the validating reader.
   */
  dispatch?: unknown;
}

/**
 * Typed parse/validation failure for an AgentAction dunning payload (FIX D). A
 * DunningPayloadError means the STORED ROW is malformed/tampered — not a transport
 * or infrastructure fault — so decideAgentAction maps it to a clean "malformed"
 * result (dismiss + re-run the agent) instead of surfacing a 500.
 */
export class DunningPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DunningPayloadError";
  }
}

/**
 * Parse + validate an AgentAction.payload string into a DunningPayload. HARD
 * INVARIANTS (adversarial fix 2, defense-in-depth), all thrown BEFORE any send so
 * the claim tx rolls back (every throw is a DunningPayloadError — FIX D):
 *  - payload.level must equal context.level — a mismatch means the payload was
 *    tampered/corrupted (e.g. an edit flipped the top-level level while the context
 *    still carries the level-4 INTERNAL call-note), and executing could email
 *    private commentary to a broker.
 *  - the consolidated context must carry a NON-EMPTY items[] and every item must
 *    have a string financialsId + an INTEGER grossRateCents (C-5 money boundary:
 *    a NaN/float/negative amount is garbage — throw, never coerce), and totalCents
 *    must be a finite integer. A broker proposal with no covered invoices, or a
 *    non-integer amount, is corrupt and must not send.
 *
 * LEGACY (FIX D): a pre-consolidation SINGLE-item payload lacks item.financialsId /
 * item.perInvoiceLevel but DOES carry top-level payload.financialsId — normalize it
 * (item.financialsId ← payload.financialsId, perInvoiceLevel ← payload.level) so a
 * deploy-window approve of an old-grain row works instead of 500ing. A MULTI-item
 * payload missing ids is real corruption and still hard-errors: the top-level
 * financialsId can only vouch for one invoice.
 */
export function parseDunningPayload(raw: string): DunningPayload {
  let obj: DunningPayload;
  try {
    obj = JSON.parse(raw) as DunningPayload;
  } catch {
    throw new DunningPayloadError("parseDunningPayload: payload is not valid JSON");
  }
  if (
    !obj ||
    typeof obj.financialsId !== "string" ||
    typeof obj.customerId !== "string" ||
    typeof obj.subject !== "string" ||
    typeof obj.body !== "string" ||
    !obj.context ||
    typeof obj.level !== "number"
  ) {
    throw new DunningPayloadError("parseDunningPayload: malformed AR dunning payload");
  }
  if (obj.level !== obj.context.level) {
    throw new DunningPayloadError(
      `parseDunningPayload: level mismatch (payload.level=${obj.level}, context.level=${obj.context.level}) — refusing to execute a tampered/corrupted draft`
    );
  }
  // Consolidated-grain shape: a non-empty invoices[] with integer-cents money (C-5).
  const items = obj.context.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new DunningPayloadError("parseDunningPayload: consolidated payload has no covered invoices");
  }
  // LEGACY single-item fallback (FIX D): patch the missing per-item routing keys
  // from the top-level fields. Only for a SINGLE item — multi-item stays strict.
  if (items.length === 1 && items[0] && items[0].financialsId == null) {
    items[0].financialsId = obj.financialsId;
  }
  for (const it of items) {
    if (!it || typeof it.financialsId !== "string" || !it.financialsId) {
      throw new DunningPayloadError("parseDunningPayload: covered invoice missing financialsId");
    }
    if (!Number.isInteger(it.grossRateCents)) {
      throw new DunningPayloadError(
        `parseDunningPayload: covered invoice ${it.financialsId} has non-integer grossRateCents (${String(it.grossRateCents)}) — refusing garbage money`
      );
    }
    // perInvoiceLevel: legacy items lack it → default to the payload's level (the
    // old grain WAS one invoice at that level). Present-but-garbage is corruption.
    if (it.perInvoiceLevel === undefined) {
      it.perInvoiceLevel = obj.level;
    } else if (!Number.isInteger(it.perInvoiceLevel) || it.perInvoiceLevel < 1 || it.perInvoiceLevel > 4) {
      throw new DunningPayloadError(
        `parseDunningPayload: covered invoice ${it.financialsId} has invalid perInvoiceLevel (${String(it.perInvoiceLevel)})`
      );
    }
  }
  if (!Number.isInteger(obj.context.totalCents)) {
    throw new DunningPayloadError(
      `parseDunningPayload: context.totalCents is not an integer (${String(obj.context.totalCents)}) — refusing garbage money`
    );
  }
  // Safe-edit overrides (all optional): present-but-wrong-type is a hard error before
  // send (a corrupt/tampered override could otherwise smuggle a non-string into render).
  if (obj.note !== undefined && typeof obj.note !== "string") {
    throw new DunningPayloadError("parseDunningPayload: note is present but not a string");
  }
  if (obj.overrides !== undefined) {
    const o = obj.overrides;
    if (!o || typeof o !== "object") {
      throw new DunningPayloadError("parseDunningPayload: overrides is present but not an object");
    }
    for (const key of ["subjectOverride", "proseOpeningOverride", "proseClosingOverride", "note"] as const) {
      const v = (o as Record<string, unknown>)[key];
      if (v !== undefined && typeof v !== "string") {
        throw new DunningPayloadError(`parseDunningPayload: overrides.${key} is present but not a string`);
      }
    }
  }
  return obj;
}
