/**
 * SIGNED KEYSET CURSOR for the money-ranked inbox list.
 *
 * Same wire shape and the same signing mechanism as the surface this one
 * replaces (`src/lib/needs-attention/cursor.ts`): `<base64url JSON>.<base64url
 * HMAC-SHA256 of that segment>`, signed with `BETTER_AUTH_SECRET`, verified
 * BEFORE the untrusted JSON is parsed. What differs is the SORT KEY it carries,
 * because the inbox orders by money:
 *
 *   priorityRank ASC, exposureBand ASC, exposureCents DESC, priorityAt ASC, id ASC
 *
 * `import "server-only"` is deliberate even though `node:crypto` already makes
 * this server-only in fact: without the marker a future `"use client"` import
 * passes `tsc` and `vitest` and fails only in `npm run build` (C-8). Clients
 * never see anything but the opaque `nextCursor` string.
 *
 * THE CURSOR IS TENANT- AND FILTER-BOUND, and this module owns both checks
 * rather than trusting a caller convention: a cursor minted for one org is
 * refused under another even when the filter hash matches, and a cursor minted
 * under `q=acme` is refused when replayed without it. Without the filter
 * binding, changing a filter mid-traversal would resume from a keyset position
 * that means something different — silently skipping or repeating rows.
 */
import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { EXPOSURE_BAND_PRICED, EXPOSURE_BAND_UNPRICED } from "./contract";
import type { CanonicalInboxFilters } from "./list-types";

/** Matches `src/lib/env.ts`'s `BETTER_AUTH_SECRET` floor exactly. */
const MIN_SECRET_LENGTH = 16;

/** Bump ONLY when the payload shape changes; an older cursor then fails closed
 *  as `malformed` instead of being read under stale field assumptions. */
export const INBOX_CURSOR_FORMAT_VERSION = 1;

export interface InboxCursorFields {
  orgId: string;
  /** Sort key 1 — the tier band (see ./priority-rank.ts). */
  priorityRank: number;
  /** Sort key 2 — 0 priced / 1 unpriced. */
  exposureBand: number;
  /** Sort key 3, DESC. NULL exactly when `exposureBand === 1` (the DB CHECK). */
  exposureCents: number | null;
  /** Sort key 4, ISO 8601. */
  priorityAt: string;
  /** Sort key 5 — the tie-breaker that makes the order TOTAL. */
  id: string;
  /** The instant the first page fixed; later pages are bounded by it. */
  asOf: string;
  /** Canonical hash of the filters this traversal was started under. */
  filterHash: string;
}

/** Build the Prisma keyset predicate for rows strictly after this cursor. */
export function inboxAfterCursor(cursor: InboxCursorFields) {
  const priorityAt = new Date(cursor.priorityAt);
  const head = {
    priorityRank: cursor.priorityRank,
    exposureBand: cursor.exposureBand,
  };
  const withCents = { ...head, exposureCents: cursor.exposureCents };
  return {
    OR: [
      { priorityRank: { gt: cursor.priorityRank } },
      {
        priorityRank: cursor.priorityRank,
        exposureBand: { gt: cursor.exposureBand },
      },
      ...(cursor.exposureCents !== null
        ? [{ ...head, exposureCents: { lt: cursor.exposureCents } }]
        : []),
      { ...withCents, priorityAt: { gt: priorityAt } },
      { ...withCents, priorityAt, id: { gt: cursor.id } },
    ],
  };
}

interface InboxCursorPayload extends InboxCursorFields {
  v: number;
}

const payloadSchema: z.ZodType<InboxCursorPayload> = z
  .object({
    v: z.literal(INBOX_CURSOR_FORMAT_VERSION),
    orgId: z.string().min(1),
    priorityRank: z.number().finite().int(),
    // PINNED TO THE CLOSED VOCABULARY, not merely "an integer"
    // (`EXPOSURE_BANDS` in ./contract.ts is the law). A cursor is the ONE band
    // value this process accepts from outside the database, and the DB CHECK
    // does not constrain the column to {0,1} — it only ties `1` to a NULL cents.
    // A cursor claiming band `2` therefore names a keyset position no row can
    // occupy, and the coherence check further down would happily wave it through
    // (2 !== 0, cents null → "consistent"). Rejecting it here is the fail-closed
    // answer; accepting it silently ends a traversal one page early.
    exposureBand: z.union([
      z.literal(EXPOSURE_BAND_PRICED),
      z.literal(EXPOSURE_BAND_UNPRICED),
    ]),
    exposureCents: z.number().finite().int().nullable(),
    priorityAt: z.string().min(1).refine(isParsableDate, "priorityAt must be a parsable date"),
    id: z.string().min(1),
    asOf: z.string().min(1).refine(isParsableDate, "asOf must be a parsable date"),
    filterHash: z.string().min(1),
  })
  .strict();

function isParsableDate(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

/**
 * A discriminated union, never a bare boolean: the route must tell "your link
 * was edited" (`tampered`) apart from "start a fresh traversal"
 * (`filter-mismatch`) apart from "this was never a cursor" (`malformed`).
 */
export type InboxCursorVerification =
  | { status: "valid"; cursor: InboxCursorFields }
  | { status: "tampered" }
  | { status: "filter-mismatch" }
  | { status: "malformed" };

/**
 * Canonical hash of the filter set a cursor is bound to. The RAW `q` is hashed,
 * not a case-folded form: the cursor is bound to the request that minted it, and
 * a normalisation step here would be one more place the binding and the query
 * could drift apart.
 */
export function inboxFilterHash(filters: CanonicalInboxFilters): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "v1",
        filters.view,
        filters.kind,
        filters.sourceAgent,
        filters.q,
      ])
    )
    .digest("base64url");
}

/** Bind another consumer of the same signed sort tuple to its own fixed scope. */
export function inboxCursorScopeHash(scope: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["v1", scope]))
    .digest("base64url");
}

function sign(payloadB64: string): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
    // Fail CLOSED and loudly. A `?? ""` fallback would HMAC under the empty
    // (publicly known) key, turning a "signed" cursor into an unsigned one.
    throw new Error(
      `inbox cursor signing secret is missing or too short: BETTER_AUTH_SECRET must be set ` +
        `and at least ${MIN_SECRET_LENGTH} characters (matches src/lib/env.ts's floor)`
    );
  }
  return createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

/** `timingSafeEqual` THROWS on a length mismatch, so length is checked first.
 *  The expected signature length is public; WHICH byte first differs is not. */
function signaturesMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function mintInboxCursor(fields: InboxCursorFields): string {
  const payload: InboxCursorPayload = { v: INBOX_CURSOR_FORMAT_VERSION, ...fields };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded)}`;
}

export function verifyInboxCursor(
  token: string,
  expected: { orgId: string; filterHash: string }
): InboxCursorVerification {
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    return { status: "malformed" };
  }
  const [encoded, signature] = parts;
  // Signature FIRST: attacker-supplied JSON is never parsed unless the HMAC
  // already proves this server minted it.
  if (!signaturesMatch(signature, sign(encoded))) return { status: "tampered" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { status: "malformed" };
  }
  const result = payloadSchema.safeParse(parsed);
  if (!result.success) return { status: "malformed" };

  // Rebuilt field by field rather than spread-minus-`v`: the returned object is
  // then exactly `InboxCursorFields`, and a field added to the wire payload
  // cannot leak into it unnoticed.
  const payload = result.data;
  const cursor: InboxCursorFields = {
    orgId: payload.orgId,
    priorityRank: payload.priorityRank,
    exposureBand: payload.exposureBand,
    exposureCents: payload.exposureCents,
    priorityAt: payload.priorityAt,
    id: payload.id,
    asOf: payload.asOf,
    filterHash: payload.filterHash,
  };
  if (cursor.orgId !== expected.orgId || cursor.filterHash !== expected.filterHash) {
    return { status: "filter-mismatch" };
  }
  // The DB CHECK ties these two together; a cursor that disagrees with it would
  // build a keyset predicate the index cannot satisfy, so refuse it as malformed
  // rather than paginate from an impossible position.
  // `=== UNPRICED` rather than `!== PRICED`: with the band already pinned to
  // {0,1} above the two are equivalent, and the positive form stays correct if a
  // third band is ever added instead of quietly grouping it with "unpriced".
  const bandSaysUnpriced = cursor.exposureBand === EXPOSURE_BAND_UNPRICED;
  if (bandSaysUnpriced !== (cursor.exposureCents === null)) return { status: "malformed" };

  return { status: "valid", cursor };
}
