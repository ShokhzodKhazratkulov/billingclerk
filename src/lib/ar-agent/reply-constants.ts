/**
 * AR-agent — the reply-* action vocabulary, as a PURE leaf module.
 *
 * EXTRACTED FROM `./reply-approve.ts` (Phase 2B) for exactly the reason
 * `@/lib/verify-agent/constants.ts` was extracted from `verify-agent/run.ts`:
 * the Needs Attention AR handler (`@/lib/needs-attention/handlers/ar.ts`) must
 * name these action types, and `reply-approve.ts` now imports
 * `@/lib/needs-attention/project` for its D1 projection dual-write. Without this
 * split the module graph is a real runtime cycle —
 *
 *   reply-approve.ts → needs-attention/project → needs-attention/registry
 *                    → needs-attention/handlers/ar → reply-approve.ts
 *
 * — and the registry builds its handler table at MODULE LOAD, so the cycle would
 * read `REPLY_ACTION_TYPES` while it is still in its temporal dead zone and fail
 * registration at boot (tsc and vitest stay green either way; only a real import
 * of the registry catches it).
 *
 * ZERO IMPORTS, no `server-only`: this is a vocabulary, nothing else.
 * `./reply-approve.ts` re-exports every symbol below, so no existing importer
 * changed.
 */

/**
 * The reply-* AgentAction family (R2 actionTypes). "reply-review" is the
 * fail-open raw-triage card; the other three are the classified verbs a human
 * decides on.
 */
export const REPLY_ACTION_TYPES = [
  "reply-review",
  "reply-promise",
  "reply-claims-paid",
  "reply-dispute",
] as const;

export type ReplyActionType = (typeof REPLY_ACTION_TYPES)[number];

/** Type guard: is this AgentAction.actionType one of the reply-* family? A reply
 *  card is NOT a dunning-send proposal, so decideAgentAction routes it to the
 *  reply path (skipping parseDunningPayload, which THROWS on a reply payload). */
export function isReplyAction(actionType: string): actionType is ReplyActionType {
  return (REPLY_ACTION_TYPES as readonly string[]).includes(actionType);
}
