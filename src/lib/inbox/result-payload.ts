/**
 * THE `resultJson` PAYLOAD CONTRACT — moved here VERBATIM from
 * `src/lib/needs-attention/command.ts` when the legacy package was deleted
 * (R11, owner ruling D9's archive-by-rename).
 *
 * `src/lib/inbox/action-result.ts` stated this obligation in its own header
 * before the move, so the move would not be discovered by a broken build:
 *
 *   "REMOVAL OBLIGATION, stated so it is not discovered by a broken build:
 *    when the legacy package is deleted (owner ruling D9's archive-by-rename),
 *    that validator MOVES into this package unchanged — it is not
 *    re-implemented."
 *
 * Re-implementing it would be DEFECT_LOG C-17 verbatim: the same rule fixed in
 * one copy and not the other, on a money-decision receipt ledger. So the code
 * below is byte-for-byte what `command.ts` carried — including the measured
 * `z.record` silent-drop refusal, which is the whole reason the validator is
 * more than a `safeParse`.
 *
 * PURE / CLIENT-SAFE (C-8): `zod` only. `action-result.ts` is imported by
 * `"use client"` code, so a single server import here would break
 * `npm run build` while tsc and vitest stayed green.
 */
import { z } from "zod";


/**
 * Literal from plan §6.2: "`resultJson` is strict-schema, redacted UTF-8
 * with an 8 KiB maximum enforced by Zod and a database check; it is not an
 * effect ledger." 8 KiB = 8192 bytes (base-2 kibibyte, matching the
 * `AttentionCommand.resultJson` column's intended database `CHECK`, which is
 * a later migration's concern — this module owns only the Zod side named in
 * the same sentence).
 *
 * NOTE this is a byte bound, not a JavaScript string `.length` (UTF-16 code
 * unit count) bound — a multi-byte character (e.g. `"é"` = 2 UTF-8 bytes,
 * or a supplementary-plane emoji = 4 UTF-8 bytes but only 2 UTF-16 code
 * units) must count as its ENCODED size. `validateAttentionCommandResult`
 * below measures with `TextEncoder`, never `.length` or `JSON.stringify(...).length`.
 *
 * This bound is deliberately NOT reused for the sibling `editedPayload`
 * field on the decision request body (`schemas.ts`'s
 * `ATTENTION_EDITED_PAYLOAD_MAX_BYTES`) even though both are 8192 today —
 * that is a different field on a different request shape, and that file's
 * own comment already documents it borrows this ceiling only as a
 * defensive default, not because the two fields share a rule.
 */
export const ATTENTION_COMMAND_RESULT_MAX_BYTES = 8192;

/**
 * The `resultJson` payload's value schema. NOT given as a literal field list
 * anywhere in the plan — §6.2 states resultJson's CONSTRAINTS ("strict-
 * schema, redacted UTF-8 ... not an effect ledger") but not its field names,
 * so this shape is this module's Phase 1 synthesis (flagged the same way
 * ./types.ts flags `AllowedDecision`/`VerifiedOutcome` as synthesized from
 * prose rather than quoted).
 *
 * A flat map of JSON scalars (`string | number | boolean | null`) is the
 * shape that satisfies every stated constraint at once:
 *  - "strict-schema": every value is Zod-validated against a closed union;
 *    a nested object or array is REJECTED outright, not merely
 *    unbounded-allowed the way `editedPayload`'s `z.record(z.unknown())`
 *    in schemas.ts is (that field carries a caller's free-form draft edit;
 *    this one is a system-written result summary and has no legitimate
 *    reason to nest);
 *  - "redacted": a flat scalar map has no structural channel to smuggle a
 *    raw provider response body, email content, or nested trace — only
 *    named, individually bounded-by-the-8-KiB-total facts. (Whether a
 *    SPECIFIC handler actually redacted a specific value, e.g. never wrote
 *    a bank account number into a string field, is a semantic
 *    per-action-registry concern for a later phase; this module only
 *    enforces the structural shape.)
 *  - "not an effect ledger": there is no room here for a full provider
 *    payload — only small named facts fit under the byte bound.
 */
export const attentionCommandResultValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export const attentionCommandResultSchema = z.record(
  z.string(),
  attentionCommandResultValueSchema
);

export type AttentionCommandResultPayload = z.infer<typeof attentionCommandResultSchema>;

/** Why `validateAttentionCommandResult` refused a payload. */
export const ATTENTION_COMMAND_RESULT_REFUSAL_REASONS = ["invalid_schema", "too_large"] as const;

export type AttentionCommandResultRefusalReason =
  (typeof ATTENTION_COMMAND_RESULT_REFUSAL_REASONS)[number];

/**
 * Typed outcome of validating a candidate `resultJson` payload — never
 * throws. On success, `json` is the canonical `JSON.stringify` serialization
 * ready to store in the `resultJson` column, and `byteLength` is its exact
 * UTF-8 encoded size (always `<= ATTENTION_COMMAND_RESULT_MAX_BYTES`).
 */
export type AttentionCommandResultValidation =
  | { readonly ok: true; readonly json: string; readonly byteLength: number }
  | {
      readonly ok: false;
      readonly reason: AttentionCommandResultRefusalReason;
      readonly detail: string;
    };

/**
 * Validate a candidate `resultJson` payload against all three constraints
 * named in plan §6.2 in one call: strict schema shape (flat JSON scalar
 * map, see `attentionCommandResultSchema`), UTF-8 encodability (the
 * payload is only ever built from JSON-safe scalars, so this is structural,
 * not a separate check), and the 8 KiB / 8192-BYTE maximum — measured with
 * `TextEncoder` against the canonical serialization, so a multi-byte
 * character counts as its true encoded size rather than as one JS string
 * "character." Never throws.
 *
 * Also refuses a payload where Zod's `z.record` SILENTLY STRIPPED a key
 * instead of rejecting it. PROVEN live: `JSON.parse('{"a":1,"__proto__":"x"}')`
 * yields an object whose `Object.keys` is `["a", "__proto__"]` (a normal
 * `JSON.parse`-produced own data property, not prototype assignment), yet
 * `z.record(...).safeParse(...)` on that object returns `success: true` with
 * `Object.keys(parsed.data)` equal to `["a"]` — `"__proto__"` vanished with
 * no error. On a receipt ledger, drop-not-reject is exactly the behavior
 * plan §6.2 bans ("strict-schema" — every submitted key must be validated or
 * refused, never silently fewer than submitted). So every own key of a
 * plain-object `value` is compared against the parsed key set below, and any
 * mismatch is refused as `invalid_schema`, naming the dropped key(s).
 */
export function validateAttentionCommandResult(value: unknown): AttentionCommandResultValidation {
  const parsed = attentionCommandResultSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      reason: "invalid_schema",
      detail: parsed.error.issues.map((issue) => issue.message).join("; ") || "invalid resultJson payload",
    };
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const inputKeys = Object.keys(value as Record<string, unknown>);
    const parsedKeys = new Set(Object.keys(parsed.data));
    const droppedKeys = inputKeys.filter((key) => !parsedKeys.has(key));
    if (droppedKeys.length > 0) {
      return {
        ok: false,
        reason: "invalid_schema",
        detail: `resultJson silently dropped key(s) instead of rejecting them: ${droppedKeys.join(", ")}`,
      };
    }
  }

  const json = JSON.stringify(parsed.data);
  const byteLength = new TextEncoder().encode(json).length;

  if (byteLength > ATTENTION_COMMAND_RESULT_MAX_BYTES) {
    return {
      ok: false,
      reason: "too_large",
      detail: `resultJson serializes to ${byteLength} bytes, exceeding the ${ATTENTION_COMMAND_RESULT_MAX_BYTES}-byte (8 KiB) maximum`,
    };
  }

  return { ok: true, json, byteLength };
}
