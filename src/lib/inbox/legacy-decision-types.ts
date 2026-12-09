/**
 * THE WIRE SHAPE of the R13 legacy-decisions lookup — the archive reader's only
 * contract with the outside world.
 *
 * ZERO SERVER IMPORTS BY LAW (DEFECT_LOG C-8), exactly like `./list-types.ts`:
 * the `"use client"` card component imports from here, so a single transitive
 * import of `db` / `with-org` / `pg` / `server-only` would break `npm run build`
 * with "Can't resolve 'dns'" while `tsc` and `vitest` both stay green. This file
 * may import nothing but plain types.
 */

/**
 * ONE prior decision, normalised across the two archived table families
 * (`AgentActionArchive` self-reports its own decision; `NeedsAttentionItemArchive`
 * held the card while `AttentionCommandArchive` recorded each decision against
 * it). `source` names which archive the row came from so a reader can trace it
 * back if the summary below is not enough.
 *
 * Every field is nullable exactly where the underlying archive row can be null
 * — never coerced to a placeholder, per C-5's "never `||0`" and its date/text
 * analogue: a null decidedAt means "never decided", not "decided now".
 */
export interface LegacyDecision {
  id: string;
  source: "agent-action" | "attention-command";
  actionType: string;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  outcome: string | null;
  /** A bounded, already-redacted preview of the decision's payload/result —
   *  never the full blob, never re-redacted here (the archive stores it
   *  redacted already). */
  payloadHighlight: string | null;
  createdAt: string;
}

export interface LegacyDecisionsResponse {
  entityType: string;
  entityId: string;
  decisions: LegacyDecision[];
}

/** The bound both the reader and the route enforce — kept here so a future
 *  caller building the query string and the server answering it cannot drift. */
export const LEGACY_DECISIONS_MAX = 50;

export function legacyDecisionsSearchParams(entityType: string, entityId: string): URLSearchParams {
  const params = new URLSearchParams();
  params.set("entityType", entityType);
  params.set("entityId", entityId);
  return params;
}
