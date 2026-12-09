import "server-only";

import { createHash } from "node:crypto";

/**
 * MCP Phase 1 (N6) — the SERVER-DERIVED dedupe key for `propose_action`.
 *
 * WHY THIS EXISTS. An MCP tool call is retried by the model's transport whenever the
 * response is lost (stream drop, timeout, client reconnect). Without a stable identity for
 * "this exact proposal", one owner intent becomes two Proposed cards in the Agent Inbox.
 * The key is written to `AgentAction.dedupeKey`, which carries a PARTIAL unique index over
 * (orgId, agent, dedupeKey) WHERE dedupeKey IS NOT NULL AND status = 'Proposed'
 * (migration 20260804010000_mcp_phase1_propose_dedupe). Scoping the index to OPEN rows is
 * what makes a retry idempotent without letting a proposal dismissed weeks ago silently
 * swallow a legitimate re-proposal of the same action.
 *
 * NEVER CLIENT-SUPPLIED. Two independent reasons, both fatal:
 *  - an MCP request id is not stable across a model retry, so it does not dedupe anything;
 *  - an attacker-influenced key turns a write tool into a READ primitive — a unique
 *    violation on a guessed key is an existence oracle for another proposal in the org.
 *
 * `reasoning` IS DELIBERATELY NOT HASHED. It is model prose. A model retrying after a lost
 * response reproduces structured arguments reliably and prose unreliably, so hashing it
 * would make almost every real retry MISS. It is accepted as an argument anyway so that
 * the exclusion is a tested property of THIS function rather than a discipline the call
 * site is trusted to remember.
 *
 * STANDING LAW FOR THE CANONICAL FORM. Canonicalize only SHAPE — key order, whitespace,
 * number form — over the FULL validated payload. Never a field subset, never a value
 * transform (no lowercasing, no trimming, no rounding, no dropping empties).
 * Over-normalization silently swallows a genuinely DIFFERENT action, and the asymmetry
 * this whole substrate is built around is: a duplicate open card is visible and costs one
 * dismissal; a swallowed proposal is invisible and the owner believes he filed something
 * he did not. ACCEPT double-propose, REJECT false dedupe.
 *
 * PURE MODULE (C-8): `node:crypto` only. No db / with-org / pg / Prisma, so it is safe to
 * import from a tool wrapper. `server-only` keeps a client component from pulling
 * `node:crypto` into the browser bundle as a build error rather than a runtime mystery.
 */

/** Version tag — prefixes the key AND is the first element of the hashed identity, so a
 *  future canonicalization change produces a visibly different key rather than a silent
 *  collision with v1 rows. */
export const PROPOSE_DEDUPE_KEY_VERSION = "v1";

/** Depth ceiling for canonicalization. Converts an unbounded/cyclic payload from a stack
 *  overflow (opaque 500) into a structured, attributable failure. */
const MAX_CANONICAL_DEPTH = 32;

/** A payload this function refuses to canonicalize, with the path to the offending value.
 *  Callers map it to a structured MCP error — never a stack trace over the wire. */
export class ProposeDedupeKeyError extends Error {
  readonly path: string;

  constructor(message: string, path: string) {
    super(`propose dedupe key: ${message} at ${path}`);
    this.name = "ProposeDedupeKeyError";
    this.path = path;
  }
}

/** Lexicographic by UTF-16 code unit — NEVER `localeCompare`, which is locale-dependent
 *  and would make the key differ between machines/runtimes. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Only JSON.parse-reachable objects qualify. A Date, Map, or class instance is rejected
 *  rather than silently canonicalized to `{}` (a value transform, and a false-dedupe). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "object") {
    const name = (value as object).constructor?.name;
    return name ? `non-plain object (${name})` : "non-plain object";
  }
  return type;
}

function canonicalize(value: unknown, path: string, depth: number): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new ProposeDedupeKeyError(
      `payload nests deeper than ${MAX_CANONICAL_DEPTH} levels (or is cyclic)`,
      path
    );
  }

  if (value === null) return "null";

  const type = typeof value;
  if (type === "boolean") return value === true ? "true" : "false";
  if (type === "string") return JSON.stringify(value);
  if (type === "number") {
    if (!Number.isFinite(value)) {
      throw new ProposeDedupeKeyError(`non-finite number (${String(value)})`, path);
    }
    // ECMA-262 Number::toString is the number form; -0 serializes as "0", which is
    // correct: -0 === 0, so the two describe the SAME action, not a swallowed one.
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    // Array ORDER is significant and preserved — reordering an array is a different action.
    const items = value.map((item, index) =>
      canonicalize(item, `${path}[${index}]`, depth + 1)
    );
    return `[${items.join(",")}]`;
  }

  if (isPlainObject(value)) {
    // Sort own enumerable string keys; drop NOTHING. A key present with a `null` value is
    // NOT the same as an absent key, and both survive here.
    const entries = Object.keys(value)
      .sort(compareCodeUnits)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalize(value[key], `${path}.${key}`, depth + 1)}`
      );
    return `{${entries.join(",")}}`;
  }

  // `undefined`, bigint, symbol, function, Date, Map, class instances. JSON.parse can
  // never produce any of them, so this can only fire on an in-process programming error —
  // and it fires LOUDLY instead of dropping the value (JSON.stringify drops an
  // undefined-valued key, which would be exactly the over-normalization banned above).
  throw new ProposeDedupeKeyError(`unsupported value of type ${describe(value)}`, path);
}

/**
 * Deterministic JSON text for a zod-parsed payload: object keys sorted, array order
 * preserved, nothing dropped, no incidental whitespace. Run this over the output of a
 * `.strict()` zod parse, never over the raw client object.
 */
export function canonicalJson(value: unknown): string {
  return canonicalize(value, "$", 0);
}

/** The complete `propose_action` arguments, as validated server-side. */
export interface ProposeActionIdentity {
  /** Tenant. LEADS the hashed identity and the DB index; removing it leaks across tenants. */
  orgId: string;
  /** Proposing agent — "chat-agent" today. An index COLUMN, so each agent gets its own key space. */
  agent: string;
  actionType: string;
  entityType: string;
  entityId: string;
  /** The ZOD-PARSED (`.strict()`) payload — JSON values only. */
  payload: unknown;
  /** Model prose. Accepted and DELIBERATELY NOT HASHED — see the module docstring. */
  reasoning: string;
}

/**
 * `"v1:"` + sha256 hex of the canonical identity. 67 chars, stable across a retry that
 * reproduces the same structured arguments with different prose.
 *
 * @throws {ProposeDedupeKeyError} when the payload contains a value JSON cannot represent.
 */
export function deriveProposeDedupeKey(identity: ProposeActionIdentity): string {
  const canonicalIdentity = JSON.stringify([
    PROPOSE_DEDUPE_KEY_VERSION,
    identity.orgId,
    identity.agent,
    identity.actionType,
    identity.entityType,
    identity.entityId,
    canonicalJson(identity.payload),
    // identity.reasoning is intentionally absent. Do not add it.
  ]);

  const digest = createHash("sha256").update(canonicalIdentity, "utf8").digest("hex");
  return `${PROPOSE_DEDUPE_KEY_VERSION}:${digest}`;
}
