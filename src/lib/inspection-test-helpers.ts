/**
 * Shared fixtures for the inspection unit suites (inspection.test.ts and
 * inspection-evidence.test.ts — split for the LOC ratchet, one fake tx).
 * Test-only module: nothing in src/ imports it outside *.test.ts files.
 */
import { vi } from "vitest";
import type { Db } from "./inspection";
import { PHOTO_ANGLES } from "./inspection-shared";

export const ORG = "org_a";
export const INSP = "insp_1";

/** Evaluate the subset of Prisma where-syntax these helpers use:
 *  scalar equality, { in: [...] }, { not: x }, and null. */
export function whereMatches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (cond !== null && typeof cond === "object") {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (Array.isArray(c.in)) {
        if (!c.in.includes(row[key])) return false;
        continue;
      }
      if ("not" in c) {
        if (row[key] === c.not) return false;
        continue;
      }
      throw new Error(`whereMatches: unsupported condition on ${key}`);
    }
    if (row[key] !== cond) return false;
  }
  return true;
}

/** In-memory fake tx over ONE inspection row + a photo/damage count. updateMany
 *  applies data only when the where (incl. the status guard) matches — the
 *  same count-0-on-illegal-transition contract as Postgres.
 *  `signAfterInsert`: flip the row's status to a signed value the moment the
 *  first photo/damage create runs — simulates a concurrent sign landing between
 *  the pre-insert guard read and the post-insert re-read (F9). */
export function fakeTx(
  row: Record<string, unknown>,
  opts: {
    photoCount?: number;
    photoAngles?: readonly string[];
    damageCount?: number;
    signAfterInsert?: string;
    existingPhoto?: Record<string, unknown> | null;
    existingDamage?: Record<string, unknown> | null;
    /** Rows the SCOPE lookups (findFirst by id) search — condition capture
     *  re-scopes anchorPhotoId/damageId to the token's own inspection+phase, and
     *  a fixture holding one row cannot tell an in-scope hit from a fixture that
     *  answers every query. Give it at least two. */
    photos?: Record<string, unknown>[];
    damages?: Record<string, unknown>[];
  } = {}
) {
  const flipOnInsert = () => {
    if (opts.signAfterInsert) row.status = opts.signAfterInsert;
  };
  /** Every damage id the code under test actually deleted, in order. The
   *  reconciliation's whole job is a DELETE, and a test that only reads the
   *  returned ids would pass against a function that computed them and wrote
   *  nothing. */
  const deletedDamageIds: string[] = [];
  /** The rows `inspectionDamage.findMany`/`deleteMany` actually search — either
   *  the caller's explicit `damages` fixture (each row inherits this
   *  inspection's org/id unless it overrides them, so a fixture only needs to
   *  state the field it's testing — usually `phase`) or, absent that, the
   *  `damageCount` synthetic ids. SHARED by both methods so a mark `findMany`
   *  reports as live is checked against the exact same row `deleteMany` would
   *  remove it from.
   *
   *  `damageCount` is phase-agnostic BY DESIGN — "this many marks exist in
   *  whichever phase this call queries," not "this many marks span every
   *  phase" — so its synthetic rows take the query's own `phase` rather than
   *  asserting one. Only a test that opts into the explicit `damages` fixture
   *  is making a phase claim the query can actually fail to match. */
  const knownDamages = (where: Record<string, unknown>): Record<string, unknown>[] =>
    opts.damages && opts.damages.length > 0
      ? opts.damages.map((damage) => ({ orgId: row.orgId, inspectionId: row.id, ...damage }))
      : Array.from({ length: opts.damageCount ?? 0 }, (_unused, index) => ({
          id: `damage_live_${index + 1}`,
          orgId: row.orgId,
          inspectionId: row.id,
          phase: where.phase,
        }));
  const photoCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    flipOnInsert();
    return { id: "photo_new", ...data };
  });
  const damageCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    flipOnInsert();
    return { id: "damage_new", ...data };
  });
  const tx = {
    deletedDamageIds,
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => [{ enabled: true }]),
    load: {
      findFirst: vi.fn(async () => ({
        orderId: "order_1",
        assignedVehicles: [{ id: "veh_1" }],
      })),
    },
    loadInspection: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        whereMatches(row, where) ? row : null
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (!whereMatches(row, where)) return { count: 0 };
          Object.assign(row, data);
          return { count: 1 };
        }
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: INSP,
        status: "Draft",
        ...data,
      })),
    },
    inspectionPhoto: {
      count: vi.fn(async () => opts.photoCount ?? 0),
      // A lookup carrying clientMutationId is the idempotency replay probe; one
      // carrying an id is a condition-link scope check. They are answered from
      // different fixtures so a scope check can actually MISS.
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        "clientMutationId" in where
          ? (opts.existingPhoto ?? null)
          : ((opts.photos ?? []).find((r) => whereMatches(r, where)) ?? null)
      ),
      findMany: vi.fn(async () =>
        (opts.photoAngles ?? PHOTO_ANGLES).map((angle) => ({ angle }))
      ),
      create: photoCreate,
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    inspectionDamage: {
      count: vi.fn(async () => opts.damageCount ?? 0),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        "clientMutationId" in where
          ? (opts.existingDamage ?? null)
          : ((opts.damages ?? []).find((r) => whereMatches(r, where)) ?? null)
      ),
      // The sign transition reads the phase's live mark IDS, not a count, so it
      // can apply the declared removals and know what the row will hold AFTER
      // them. `damageCount` still means what it always did — a fixture that
      // only says "there are two marks" gets two synthetic ids and every
      // existing attestation assertion keeps its meaning (C-33: a shared helper
      // grows a read, and a double that quietly answers `[]` would turn every
      // marks-force-null test green for the wrong reason).
      //
      // Both `findMany` and `deleteMany` filter through `knownDamages()` — the
      // SAME rows, matched against the SAME `where` via `whereMatches`. Before
      // this, `findMany` ignored `where` entirely and `deleteMany` only ever
      // looked at `where.id.in`: a phase-scoping bug in the code under test
      // (e.g. deleting a PICKUP mark from a DELIVERY sign) would leave every
      // gate here green, because the fixture never checked org/inspection/phase
      // against the id being read or removed.
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        knownDamages(where)
          .filter((damage) => whereMatches(damage, where))
          .map((damage) => ({ id: damage.id }))
      ),
      create: damageCreate,
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const ids = (where.id as { in?: string[] } | undefined)?.in ?? [];
        const known = knownDamages(where);
        // Fail closed: an id that doesn't resolve to a row this fixture knows
        // about — or resolves to one whose org/inspection/phase doesn't match
        // the rest of `where` — is NOT deleted. A real `deleteMany` matches 0
        // rows in that case too; it never trusts the caller's `id.in` alone.
        const matched = ids.filter((id) => {
          const found = known.find((damage) => damage.id === id);
          return found !== undefined && whereMatches(found, where);
        });
        deletedDamageIds.push(...matched);
        return { count: matched.length };
      }),
    },
  };
  return tx as unknown as Db & typeof tx & { deletedDamageIds: string[] };
}

export function draftRow(status = "Draft"): Record<string, unknown> {
  return {
    id: INSP,
    orgId: ORG,
    loadId: "load_1",
    vehicleId: "veh_1",
    status,
    // The clamp's lower bound. Real rows always have it, and a fixture without
    // one silently exercises only the "no createdAt" branch — C-29 by fixture.
    createdAt: new Date("2026-08-16T08:00:00.000Z"),
  };
}
