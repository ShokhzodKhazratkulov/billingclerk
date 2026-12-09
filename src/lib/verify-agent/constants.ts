/**
 * Money-verify agent — the identity constants and the one payload reader that
 * both the agent (`./run.ts`, `./decide.ts`) and the Needs Attention verify
 * handler (`@/lib/needs-attention/handlers/verify.ts`) need.
 *
 * PURE ON PURPOSE. Split out of `./run.ts` (which imports `with-org` → `db` →
 * `pg`) so the attention handler can name the agent and read a card's frozen
 * fingerprint without pulling the run stage in. Without this split the module
 * graph is a real runtime cycle — `run.ts` → `needs-attention/project` →
 * `needs-attention/registry` → `handlers/verify` → `run.ts` — and the registry
 * builds its handler table at module load, so the cycle would read
 * `VERIFY_AGENT` while it is still in its temporal dead zone and fail
 * registration at boot.
 *
 * `./run.ts` re-exports every symbol below, so no existing importer changed.
 */

/** The legacy `AgentActionArchive.agent` namespace, which is ALSO the value
 *  this agent's `AgentRun` liveness rows carry. `AgentRun` is deliberately NOT
 *  renamed by R11 (owner ruling D9 — health is measured from those rows and a
 *  rename restarts the clock at zero), so this constant survives as the RUN
 *  identity. Cards are keyed by `VERIFY_SOURCE_AGENT` below. */
export const VERIFY_AGENT = "money-verify";

/**
 * R11 — THE SPINE IDENTITY OF A VERIFY CARD. `InboxItem.sourceAgent` is an
 * index COLUMN inside `InboxItem_open_dedupe_unique`, so it is this agent's
 * whole dedupeKey namespace and must equal the prefix `inboxDedupeKey.verify`
 * mints (`verify:v1:…`). `producers.test.ts` pins the agreement.
 */
export const VERIFY_SOURCE_AGENT = "verify";

/**
 * `InboxItem.sourceType` for a verify card.
 *
 * THE `sourceId` IS `<loadId>:<checkType>`, NOT the bare load id, and that is
 * load-bearing. `InboxItem_open_source_unique` is `(orgId, sourceType,
 * sourceId) WHERE state <> 'Resolved'` — one open row per source slot. A verify
 * card's identity is (load, CHECK TYPE): one load legitimately carries a gross
 * mismatch AND a missing document at the same time. Keying the source slot on
 * the bare load id would let the FIRST finding for a load silently block every
 * other finding about it, which is a missing card and exactly the failure the
 * dedupeKey namespace exists to make impossible.
 */
export const VERIFY_SOURCE_TYPE = "load-check";

/** The source slot for one (load, check type). Built HERE so the producer and
 *  the flip rehearsal cannot derive it two different ways (C-17). */
export function verifySourceId(loadId: string, checkType: string): string {
  return `${loadId}:${checkType}`;
}

/** entityType for every verify card — the LOAD it judges (loose (type,id) pair). */
export const VERIFY_ENTITY_TYPE = "Load";

/** Status lifecycle (reuses the inbox's existing strings + one additive terminal):
 *  Proposed → Acknowledged | Dismissed | Expired. "Acknowledged" is the verify
 *  agent's approve-terminal (Approve = acknowledge, NOT send — locked doctrine); it
 *  is listable (added to the list route's LISTABLE_STATUSES) so the Decided view can
 *  show it. Proposed/Dismissed/Expired are the AR agent's own strings, reused. */
export const VERIFY_OPEN_STATUS = "Proposed";
export const VERIFY_STATUS_ACKNOWLEDGED = "Acknowledged";
export const VERIFY_STATUS_DISMISSED = "Dismissed";
export const VERIFY_STATUS_EXPIRED = "Expired";

/** Read the frozen fingerprint out of a stored verify payload, or null when the
 *  payload won't parse / carries none (legacy/malformed — never throws). */
export function readFingerprint(payload: string): string | null {
  try {
    const obj = JSON.parse(payload) as { fingerprint?: unknown };
    return typeof obj.fingerprint === "string" ? obj.fingerprint : null;
  } catch {
    return null;
  }
}
