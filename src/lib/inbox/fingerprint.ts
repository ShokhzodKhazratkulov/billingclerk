/**
 * Versioned decision-relevant source fingerprint for the Agent Inbox spine.
 *
 * MOVED HERE UNCHANGED FROM `src/lib/needs-attention/fingerprint.ts` at R11,
 * discharging the REMOVAL OBLIGATION `src/lib/inbox/executor-claim.ts` recorded
 * against it: "when the legacy package is deleted (owner ruling D9), this
 * canonicalizer MOVES here unchanged — it is never re-implemented." A second
 * hand-rolled key ordering is DEFECT_LOG C-17, and a non-deterministic hash
 * turns an idempotency CONFLICT into a false REPLAY. Only the header, the
 * pattern constant (which came across from the deleted `schemas.ts`) and the
 * `inboxProposalHash` helper at the bottom are new; the canonicalizer itself is
 * byte-for-byte what the legacy package carried.
 *
 * The original header follows, because every rule it states still binds.
 *
 * (docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md §6.1, §8, §18).
 *
 * §6.1: "`sourceFingerprint` is `vN:` plus a SHA-256 digest of handler-declared
 * decision-relevant source state." §8's registry interface requires every
 * handler to declare `fingerprintVersion: string` and
 * `fingerprintInputs(source, facts): CanonicalFingerprintInput`; this module
 * turns that declared input into the stored/wire `vN:<hex>` string.
 *
 * WHY REJECTION, NOT SILENT DROPPING, IS THE WHOLE POINT. §6.1's amended rule:
 * "`version` increments only when `sourceFingerprint` changes — that is, only
 * on a decision-relevant change... `version` is the decision CAS token." A
 * fingerprint function that silently drops a field (the way `JSON.stringify`
 * drops an `undefined`-valued key, or coerces `NaN`/`Infinity` to `null`) makes
 * a real change to that field INVISIBLE to the digest. The projection's
 * `version` would then never bump, the CAS check in §10.4 step 6 would pass
 * against a stale decision, and an operator could act on a card that silently
 * changed underneath them. Every unsupported value therefore THROWS with the
 * exact path to the offending field, rather than being coerced or omitted —
 * the same "reject, never drop" law `src/lib/mcp/propose-key.ts` established
 * for the MCP dedupe key, which this module deliberately mirrors in shape.
 *
 * STANDING LAW FOR THE CANONICAL FORM (same law as propose-key.ts): canonicalize
 * only SHAPE — key order, whitespace, number form — over the FULL declared
 * input. Never a field subset, never a value transform (no lowercasing, no
 * trimming, no rounding, no dropping empties). Object keys are sorted by UTF-16
 * code unit (never `localeCompare`, which is locale/ICU-version dependent) so
 * the digest is identical across machines. Array order is preserved — it is
 * semantically significant.
 *
 * ONE DELIBERATE DIVERGENCE FROM propose-key.ts: that module treats `-0` and
 * `0` as the same value ("`-0 === 0`, so the two describe the SAME action").
 * This module does NOT extend that reasoning to decision-relevant source
 * state, which routinely carries signed financial deltas (§6.1: "financial
 * status and cents") where a flipped sign is exactly the kind of change the
 * CAS must catch — collapsing `-0`/`0` risks masking a genuine sign error
 * upstream instead of merely being a cosmetic no-op. `-0` is therefore
 * REJECTED outright, forcing the caller to normalize it (e.g. to `0`) before
 * it ever reaches the fingerprint, so the choice is visible at the call site
 * instead of silently made here.
 *
 * CALLER OBLIGATION: `-0` arises NATURALLY on money paths a handler author
 * would not think to guard — `-cents` when `cents` is `0`, `Math.round(-0.4)`,
 * and `0 * -1` all produce `-0`, not `0`. Every `fingerprintInputs()`
 * implementation that derives a signed cents value MUST normalize with
 * `value === 0 ? 0 : value` (or equivalent) before including it, or a
 * perfectly ordinary zero-dollar computation will throw `SourceFingerprintError`
 * at fingerprint time. Because that throw happens deep in the projection path,
 * the caller (Phase 2's `projection.ts`) must catch `SourceFingerprintError`
 * and map it to a `Blocked` item — never let it propagate to a `500`.
 *
 * PURE MODULE (C-8): `node:crypto` only — a Node builtin, not a server module
 * (no `@/lib/db`, `with-org`, `pg`, `server-only`, or generated Prisma types).
 * Per the plan's file map (§18) this module carries no "client-safe" marker of
 * its own the way `./types.ts` and `./schemas.ts` do, and nothing in the plan
 * has a "use client" component calling `computeSourceFingerprint` directly —
 * the client only ever receives/echoes the resulting STRING through the
 * `AttentionTask.fingerprint` DTO field (§10.1) and the decision request's
 * `expectedFingerprint` (§10.4); it never recomputes one. The only planned
 * callers are `registry.ts`, `projection.ts`, and `decide.ts`, all explicitly
 * server-only per §18. Kept import-clean anyway so it stays safe to reuse from
 * a test harness or a future server-only caller without re-auditing this file.
 */

// Parity with cursor.ts: this module uses node:crypto, so it is server-only in
// FACT while sitting beside client-safe siblings (types.ts, schemas.ts). The
// marker makes that boundary machine-enforced rather than a convention — a
// future client import of an unmarked module passes tsc AND vitest and dies
// only in `npm run build` (defect class C-8). vitest aliases `server-only` to
// an empty shim, so the suite is unaffected.
import "server-only";

import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// CanonicalFingerprintInput — the §8 `fingerprintInputs()` return type
// ---------------------------------------------------------------------------

/**
 * The closed set of JSON-safe shapes a handler's `fingerprintInputs()` (§8) is
 * allowed to declare. Deliberately narrower than `unknown`: a handler author
 * reaching for a `Date`, a class instance, or an optional field typed
 * `T | undefined` gets a compile error here, before ever hitting the runtime
 * rejection below. Handlers must convert non-JSON values themselves (e.g. an
 * ISO string for a timestamp) so the normalization choice is visible at the
 * declaration site.
 *
 * `computeSourceFingerprint` itself still accepts `unknown` (see below) — this
 * type documents the CONTRACT for handler authors; it does not weaken the
 * runtime check, which is the actual enforcement boundary and also guards
 * against a value that reaches this type only via an `as`/`any` escape hatch.
 */
export type CanonicalFingerprintValue =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalFingerprintValue[]
  | { readonly [key: string]: CanonicalFingerprintValue };

export type CanonicalFingerprintInput = CanonicalFingerprintValue;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** A fingerprint input this module refuses to canonicalize, with the path to
 *  the offending value. Callers must let this propagate (fail closed) rather
 *  than catching it and falling back to a partial fingerprint. */
export class SourceFingerprintError extends Error {
  readonly path: string;

  constructor(message: string, path: string) {
    super(`source fingerprint: ${message} at ${path}`);
    this.name = "SourceFingerprintError";
    this.path = path;
  }
}

// ---------------------------------------------------------------------------
// Version prefix — the "vN" half of "vN:" + digest
// ---------------------------------------------------------------------------

/**
 * The version-tag half of the wire format validated in full by
 * `ATTENTION_FINGERPRINT_PATTERN` in `./schemas.ts` (`/^v\d+:[0-9a-f]{64}$/`).
 * Kept in sync with that pattern's `v\d+` segment on purpose — a version this
 * module accepts but the wire schema rejects (or vice versa) would make a
 * legitimately computed fingerprint fail Zod validation on the way out, or a
 * legitimately shaped wire string fail to be reproduced on the way in.
 */
export const SOURCE_FINGERPRINT_VERSION_PATTERN = /^v\d+$/;

function assertValidFingerprintVersion(version: string): void {
  if (!SOURCE_FINGERPRINT_VERSION_PATTERN.test(version)) {
    throw new SourceFingerprintError(
      `fingerprintVersion must match "vN" (e.g. "v1"), got ${JSON.stringify(version)}`,
      "$fingerprintVersion"
    );
  }
}

// ---------------------------------------------------------------------------
// Canonicalization
// ---------------------------------------------------------------------------

/** Depth ceiling. Converts an unbounded/cyclic input from a stack overflow
 *  (opaque crash) into a structured, attributable rejection. */
const MAX_CANONICAL_DEPTH = 32;

/** Lexicographic by UTF-16 code unit — NEVER `localeCompare`, which is
 *  locale/ICU-version dependent and would make the digest differ between
 *  machines or Node versions for the exact same declared input. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Only JSON.parse-reachable plain objects qualify. A `Date`, `Map`, `Set`,
 *  `RegExp`, or class instance is rejected rather than silently canonicalized
 *  to `{}` or its own bespoke serialization (a value transform, and exactly
 *  the kind of drop that defeats change detection). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function describeUnsupported(value: unknown): string {
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "object") {
    const name = (value as object).constructor?.name;
    return name ? `non-plain object (${name})` : "non-plain object";
  }
  return type;
}

/**
 * `Object.keys` (used below to build the canonical entry list) sees ONLY a
 * plain object's own ENUMERABLE STRING-keyed properties. Two other kinds of
 * own property exist and are invisible to it: symbol-keyed properties, and
 * non-enumerable string-keyed properties (e.g. via `Object.defineProperty`
 * with `enumerable: false`). Both would be silently dropped from the
 * canonical form — the same "reject, never drop" violation as an
 * `undefined`-valued key or a sparse-array hole, just reachable through a
 * different API instead of a literal. PROVEN:
 * `canonicalizeFingerprintInput({ a: 1, [Symbol("secret")]: 999 })` used to
 * equal the digest of `{ a: 1 }` — a real field, invisible to the digest.
 * This throws instead, naming the hidden property explicitly.
 */
function assertNoHiddenOwnProperties(value: Record<string, unknown>, path: string): void {
  const symbolKeys = Object.getOwnPropertySymbols(value);
  if (symbolKeys.length > 0) {
    throw new SourceFingerprintError(
      `object has a symbol-keyed own property (${String(symbolKeys[0])}); a dropped field would defeat change detection`,
      path
    );
  }

  const enumerableStringKeys = new Set(Object.keys(value));
  for (const key of Object.getOwnPropertyNames(value)) {
    if (!enumerableStringKeys.has(key)) {
      throw new SourceFingerprintError(
        `object has a non-enumerable own property ${JSON.stringify(key)}; a dropped field would defeat change detection`,
        `${path}.${key}`
      );
    }
  }
}

function canonicalize(value: unknown, path: string, depth: number): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new SourceFingerprintError(
      `input nests deeper than ${MAX_CANONICAL_DEPTH} levels (or is cyclic)`,
      path
    );
  }

  if (value === null) return "null";

  const type = typeof value;

  if (type === "boolean") return value === true ? "true" : "false";

  if (type === "string") return JSON.stringify(value);

  if (type === "number") {
    const num = value as number;
    if (Number.isNaN(num)) {
      throw new SourceFingerprintError(
        "NaN is not a supported fingerprint value (not deterministically comparable)",
        path
      );
    }
    if (!Number.isFinite(num)) {
      throw new SourceFingerprintError(
        `non-finite number (${String(num)}) is not a supported fingerprint value`,
        path
      );
    }
    if (Object.is(num, -0)) {
      throw new SourceFingerprintError(
        "-0 is not a supported fingerprint value (ambiguous with 0; normalize the sign before fingerprinting)",
        path
      );
    }
    return JSON.stringify(num);
  }

  if (type === "undefined") {
    throw new SourceFingerprintError(
      "undefined is not a supported fingerprint value (a dropped field would defeat change detection)",
      path
    );
  }

  if (type === "function") {
    throw new SourceFingerprintError("a function is not a supported fingerprint value", path);
  }

  if (type === "symbol") {
    throw new SourceFingerprintError("a symbol is not a supported fingerprint value", path);
  }

  if (Array.isArray(value)) {
    // Array ORDER is significant and preserved — reordering is a different
    // input. Iterate by INDEX rather than `Array.prototype.map`: `map` skips
    // holes in a sparse array entirely, which would silently drop an element
    // (`[1, , 3]`) and also render `join(",")` output that is not valid JSON
    // (`[1,,3]`). A hole is therefore an explicit rejection, named by its
    // index, same as any other unsupported value.
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const itemPath = `${path}[${index}]`;
      if (!(index in value)) {
        throw new SourceFingerprintError(
          "array has a hole at this index (sparse array); a dropped element would defeat change detection",
          itemPath
        );
      }
      items.push(canonicalize(value[index], itemPath, depth + 1));
    }
    return `[${items.join(",")}]`;
  }

  if (isPlainObject(value)) {
    assertNoHiddenOwnProperties(value, path);
    // Sort own enumerable string keys; drop NOTHING. A key present with a
    // `null` value is NOT the same as an absent key, and both survive here. A
    // key present with an `undefined` value throws (see the `type ===
    // "undefined"` branch above) instead of being silently dropped the way
    // `JSON.stringify` would drop it.
    const entries = Object.keys(value)
      .sort(compareCodeUnits)
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key], `${path}.${key}`, depth + 1)}`);
    return `{${entries.join(",")}}`;
  }

  // bigint, Date, Map, Set, RegExp, class instances. JSON.parse can never
  // produce any of these, so reaching here is an in-process programming
  // error in a handler's `fingerprintInputs()` — and it fires LOUDLY instead
  // of silently coercing to some ad hoc string.
  throw new SourceFingerprintError(`unsupported value of type ${describeUnsupported(value)}`, path);
}

/**
 * Deterministic canonical JSON text for an arbitrary fingerprint input: object
 * keys sorted, array order preserved, nothing dropped, no incidental
 * whitespace. Exposed standalone so callers/tests can inspect canonicalization
 * without also hashing.
 *
 * @throws {SourceFingerprintError} on any value canonical JSON cannot
 *   deterministically represent — `undefined`, functions, symbols, `NaN`,
 *   non-finite numbers, `-0`, or a non-plain object.
 */
export function canonicalizeFingerprintInput(value: unknown): string {
  return canonicalize(value, "$", 0);
}

// ---------------------------------------------------------------------------
// computeSourceFingerprint — the §6.1 "vN:" + SHA-256 digest
// ---------------------------------------------------------------------------

/**
 * A literal NUL (`\u0000`) joining the separately-canonicalized version and
 * input inside the hashed bytes (see `computeSourceFingerprint`). NUL can
 * never appear in canonical text: every piece of it is a JSON structural
 * character (`{}[]:,`), a digit/sign from a validated finite number, a bare
 * `true`/`false`/`null`, or `JSON.stringify` string output — which always
 * escapes control characters as `\u00XX` rather than emitting them raw. That
 * makes concatenation with this separator unambiguous: no two distinct
 * `(version, input)` pairs can ever produce the same joined byte string.
 */
const FINGERPRINT_VERSION_INPUT_SEPARATOR = "\u0000";

/**
 * `"vN:"` + the SHA-256 hex digest of the canonicalized version and the
 * canonicalized input, joined by `FINGERPRINT_VERSION_INPUT_SEPARATOR` and
 * matching `ATTENTION_FINGERPRINT_PATTERN` in `./schemas.ts`
 * (`/^v\d+:[0-9a-f]{64}$/`).
 *
 * Version and input are canonicalized SEPARATELY, each at depth 0 and each
 * rooted at path `"$"` — exactly how `canonicalizeFingerprintInput` itself
 * canonicalizes a caller's input. Earlier this function instead canonicalized
 * a synthetic `[version, input]` WRAPPER array, which put the caller's input
 * at index 1: every rejection inside `input` was reported one path segment
 * down (`"$[1].amountCents"` here vs `"$.amountCents"` from the standalone
 * helper for the SAME input), and the wrapper array itself consumed one level
 * of `MAX_CANONICAL_DEPTH` before the caller's own nesting even started — so
 * `canonicalizeFingerprintInput` did not predict this function's behavior on
 * either axis. Canonicalizing separately makes the two entry points agree on
 * both the rejection path and the depth budget for identical input.
 *
 * The version tag is still embedded INSIDE the hashed bytes (joined via the
 * NUL separator), not merely string-prefixed onto an independently computed
 * digest — the same law `deriveProposeDedupeKey` in
 * `src/lib/mcp/propose-key.ts` uses for its own version tag. That keeps a
 * version bump meaningful rather than cosmetic: a future `fingerprintVersion`
 * bump (a handler widening or narrowing its declared decision-relevant
 * fields) changes the actual digest bytes, not only the visible prefix, so a
 * `v1` and a `v2` fingerprint computed over coincidentally identical input
 * can never collide on the hash portion.
 *
 * BREAKING CHANGE NOTE: removing the wrapper changes every digest value this
 * function produces for the same `(version, input)` pair versus the prior
 * implementation. Safe today because nothing is persisted yet; once Phase 2
 * backfills stored fingerprints this would be a breaking migration.
 *
 * @param version handler-declared `fingerprintVersion` (§8), matching
 *   `/^v\d+$/` — e.g. `"v1"`.
 * @param input handler-declared decision-relevant source state (§6.1's
 *   `fingerprintInputs()` return value) — financial status and cents, load
 *   eligibility/COD state, evidence identity and consumption state, recipient
 *   and recipient provenance, policy version, kill switch/autonomy,
 *   cooldown/cap, reply/follow-up state, and provider-relevant facts,
 *   depending on the action.
 * @throws {SourceFingerprintError} if `version` is malformed, or `input`
 *   contains any value canonical JSON cannot deterministically represent.
 */
export function computeSourceFingerprint(version: string, input: unknown): string {
  assertValidFingerprintVersion(version);
  const canonicalVersion = canonicalize(version, "$", 0);
  const canonicalInput = canonicalize(input, "$", 0);
  const canonical = `${canonicalVersion}${FINGERPRINT_VERSION_INPUT_SEPARATOR}${canonicalInput}`;
  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `${version}:${digest}`;
}

/**
 * The wire shape of a stored fingerprint. Came across from the deleted
 * `src/lib/needs-attention/schemas.ts`, which is the only reason it is declared
 * here rather than beside the schemas: this module is the one that PRODUCES the
 * string, so a producer and its validator can no longer live in packages that
 * are deleted independently of each other.
 */
export const INBOX_FINGERPRINT_PATTERN = /^v\d+:[0-9a-f]{64}$/;

/**
 * THE CONTENT hash a producer stores in `InboxItem.proposalHash` — deliberately
 * a DIFFERENT question from `sourceFingerprint` (contract §3):
 *
 *   · `sourceFingerprint` = "did the decision-relevant FACTS move?" A change
 *     bumps `version` and invalidates any decision open on the owner's screen.
 *   · `proposalHash`      = "did the card's CONTENT move?" A change refreshes
 *     the row in place and must NOT bump `version`, or an hourly cron would
 *     409 every open decision for a cosmetic edit.
 *
 * It reuses `computeSourceFingerprint`'s canonicalizer rather than hashing
 * `JSON.stringify` output, because `JSON.stringify` DROPS `undefined`-valued
 * keys and sparse-array holes — the exact silent-drop this package refuses
 * everywhere else. A dropped field means a content change the card never shows.
 */
export function inboxProposalHash(input: unknown): string {
  return computeSourceFingerprint("v1", input);
}
