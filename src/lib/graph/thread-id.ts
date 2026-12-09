import "server-only";

/**
 * THE GRAPH THREAD-ID: one builder, one parser, one charset.
 *
 *     v{graphVersion}|org:{orgId}|g:{graphName}|k:{scopeKey}
 *
 * e.g. `v1.0.0|org:org_default|g:proof|k:item:cme0q...`
 *
 * WHY THE ORG IS IN THE STRING AT ALL. LangGraph hands the checkpointer exactly
 * one identifier for "which conversation is this" — `configurable.thread_id` —
 * and it is caller-supplied. RLS is the wall (every saver statement runs inside
 * `withOrg`, so a foreign row is invisible), but a wall with no alarm is a wall
 * you only discover you needed after someone walks into it. Carrying the org in
 * the thread id lets the saver ASSERT, on every single call, that the thread the
 * caller named belongs to the org the GUC is scoped to — a mismatch is a bug in
 * the CALLER (a thread id built for org A passed under org B's config), and it
 * throws loudly at the boundary instead of silently returning `undefined` and
 * letting a graph start over from nothing. See `prisma-saver.ts`.
 *
 * WHY THE GRAPH VERSION IS THE FIRST SEGMENT. `InboxItem.graphVersion` exists so
 * "a redeployed graph can refuse a checkpoint it did not write"
 * (prisma/schema.prisma). Putting the version INSIDE the thread id makes that
 * refusal structural rather than a runtime check somebody has to remember: a v2
 * graph derives a different thread id for the same scope key, so it cannot find
 * v1 state even by accident. Proven in `proof-graph.db.test.ts`.
 *
 * ⚠️ DIVERGENCE FROM THE R3 PLACEHOLDER, DELIBERATE AND UNRESOLVED. The inert
 * `threadId` values written today (`src/lib/inbox/pipeline-alarms.ts:150`,
 * `src/lib/inbox/spine-schema.db.fixture.ts:33`) use the older shape
 * `v1:<orgId>:item:<id>`, which carries neither a graph name nor a real graph
 * version. `parseGraphThreadId` REJECTS that shape rather than best-effort
 * parsing it — accepting both would make the org-prefix tripwire depend on
 * guessing which scheme a string is in, and a tripwire that guesses is not a
 * tripwire. R10, which is the first release that actually binds items to graphs,
 * must move producers onto `graphThreadId()`; until then nothing writes both.
 */

/**
 * `|` is the field separator, so it may never appear inside a segment, and
 * neither may an empty segment (an empty org or scope key would make two
 * different threads share one id). The org charset is deliberately IDENTICAL to
 * the one `withOrg` accepts (`src/lib/with-org.ts:47`) — if the org-id scheme
 * ever widens, both must widen together or a legal org becomes unaddressable.
 */
const ORG_ID_RE = /^[a-zA-Z0-9_-]+$/;
/** Version and graph name are code-authored identifiers, not user input. */
const NAME_RE = /^[A-Za-z0-9._-]+$/;

export interface GraphThreadParts {
  graphVersion: string;
  orgId: string;
  graphName: string;
  /** Whatever the graph considers one unit of work: `item:<id>`, `tick:<iso>`… */
  scopeKey: string;
}

function requireSegment(value: string, field: string, pattern?: RegExp): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`graphThreadId: ${field} must be a non-empty string`);
  }
  if (value.includes("|")) {
    throw new Error(
      `graphThreadId: ${field} must not contain "|" (the segment separator); got ${JSON.stringify(value)}`
    );
  }
  if (pattern && !pattern.test(value)) {
    throw new Error(`graphThreadId: ${field} ${JSON.stringify(value)} is not a legal identifier`);
  }
  return value;
}

/** Build a thread id. Throws on any segment that could make two threads collide. */
export function graphThreadId(parts: GraphThreadParts): string {
  const graphVersion = requireSegment(parts.graphVersion, "graphVersion", NAME_RE);
  const orgId = requireSegment(parts.orgId, "orgId", ORG_ID_RE);
  const graphName = requireSegment(parts.graphName, "graphName", NAME_RE);
  const scopeKey = requireSegment(parts.scopeKey, "scopeKey");
  return `v${graphVersion}|org:${orgId}|g:${graphName}|k:${scopeKey}`;
}

/**
 * Parse a thread id, or THROW. There is no `null` return and no lenient mode on
 * purpose: every caller of this function is about to use the result to decide
 * whether a checkpoint read/write is allowed to proceed, and "I could not parse
 * it" must never degrade into "then I will not check".
 */
export function parseGraphThreadId(threadId: string): GraphThreadParts {
  if (typeof threadId !== "string" || threadId.length === 0) {
    throw new Error(`parseGraphThreadId: thread_id must be a non-empty string`);
  }
  const segments = threadId.split("|");
  if (segments.length !== 4) {
    throw new Error(
      `parseGraphThreadId: expected 4 "|"-separated segments, got ${segments.length} ` +
        `in ${JSON.stringify(threadId)} (scheme: v{graphVersion}|org:{orgId}|g:{graphName}|k:{scopeKey})`
    );
  }
  const [versionSeg, orgSeg, nameSeg, scopeSeg] = segments;
  const prefixed = (seg: string, prefix: string, field: string): string => {
    if (!seg.startsWith(prefix)) {
      throw new Error(
        `parseGraphThreadId: ${field} segment must start with ${JSON.stringify(prefix)}; got ${JSON.stringify(seg)}`
      );
    }
    return seg.slice(prefix.length);
  };
  const parts: GraphThreadParts = {
    graphVersion: prefixed(versionSeg, "v", "graphVersion"),
    orgId: prefixed(orgSeg, "org:", "orgId"),
    graphName: prefixed(nameSeg, "g:", "graphName"),
    scopeKey: prefixed(scopeSeg, "k:", "scopeKey"),
  };
  // Re-derive and compare: the cheapest possible proof that the parse is exact
  // and that every segment satisfies the same rules the builder enforces. A
  // hand-rolled per-field re-validation here could drift from `graphThreadId`;
  // a round-trip cannot.
  const rebuilt = graphThreadId(parts);
  if (rebuilt !== threadId) {
    throw new Error(
      `parseGraphThreadId: ${JSON.stringify(threadId)} is not a canonical thread id ` +
        `(round-trips to ${JSON.stringify(rebuilt)})`
    );
  }
  return parts;
}
