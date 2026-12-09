/**
 * Shared submitPti test fixture — the minimal fake Prisma.TransactionClient,
 * the actor, the two-item template and the base input.
 *
 * Lifted out of pti.test.ts when the 396.13 prior-review suites pushed that
 * file past the LOC ceiling (fake-tx.fixture.ts precedent, ar/execute). Both
 * suites must drive the SAME fake, or a change to one would silently stop
 * being exercised by the other.
 */
import { vi } from "vitest";
import type { PtiSubmitInput } from "./pti";
import type { Db } from "./pti-db";
import type { MobileContext } from "@/lib/mobile/context";
import type { PtiChecklistSectionDef } from "@/lib/mobile/pti-contract";

export const ORG = "org_a";
export const DRIVER = "driver_1";

export const SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "engine",
    label: "Engine",
    items: [{ key: "oil_level", label: "Oil level", critical: false }],
  },
  {
    key: "brakes",
    label: "Brakes",
    items: [{ key: "chambers", label: "Brake chambers", critical: true }],
  },
];

export const ACTOR: MobileContext = {
  userId: "user_1",
  email: "driver@example.com",
  orgId: ORG,
  role: "driver",
  driverId: DRIVER,
};

/** The nested-write operations a Prisma create/update input can carry. Each
 *  one can smuggle a row literal, so each is unwrapped to the row(s) it would
 *  actually write. */
const NESTED_WRITE_OPS = ["create", "createMany", "connectOrCreate", "upsert"] as const;
type NestedWriteOp = (typeof NESTED_WRITE_OPS)[number];

function isRowObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/** One value or a list of them, narrowed to the object rows. */
function toRows(value: unknown): Record<string, unknown>[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter(isRowObject);
}

/** The row literals `field.<op>` would write. */
function rowsForOp(nested: Record<string, unknown>, op: NestedWriteOp): Record<string, unknown>[] {
  switch (op) {
    case "create":
      return toRows(nested.create);
    case "createMany":
      return toRows(nested.createMany).flatMap((entry) => toRows(entry.data));
    case "connectOrCreate":
      return toRows(nested.connectOrCreate).flatMap((entry) => toRows(entry.create));
    case "upsert":
      return toRows(nested.upsert).flatMap((entry) => [
        ...toRows(entry.create),
        ...toRows(entry.update),
      ]);
  }
}

/**
 * Reject a nested write that carries `orgId`, the way the real Prisma client
 * does (D-2026-0909-4, C-78). Without this the fake accepted the shape that
 * threw on every production submit, and the whole unit suite stayed green
 * while POST /api/mobile/v1/pti 500'd. Reads the DATA the code passed, not a
 * comment about it.
 *
 * Scans EVERY nested write key rather than a hand-kept list of relations: a
 * new composite child of PtiInspection is covered the day it is written, with
 * no edit here. Every child of PtiInspection reaches it through the composite
 * [orgId, inspectionId] key, so orgId in a nested row is always the defect.
 */
function assertNoNestedOrgId(data: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(data)) {
    if (!isRowObject(value)) continue;
    for (const op of NESTED_WRITE_OPS) {
      if (!(op in value)) continue;
      if (!rowsForOp(value, op).some((row) => "orgId" in row)) continue;
      throw new Error(
        "Invalid `tx.ptiInspection.create()` invocation\n\n" +
          `Unknown argument \`orgId\` in ${field}.${op}. ` +
          "Available options are marked with ?."
      );
    }
  }
}

/** Minimal fake Prisma.TransactionClient for submitPti — mirrors
 *  inspection-test-helpers.ts's fakeTx shape/spirit but scoped to the PTI
 *  model. No $executeRawUnsafe on purpose: logAction's documented fallback
 *  (audit.ts) then calls tx.auditLog.create directly. */
export function fakeTx(opts: {
  requireDefectPhoto?: boolean;
  replay?: Record<string, unknown> | null;
  occurrence?: Record<string, unknown> | null;
  template?: { id: string; equipmentType: string; sections: unknown } | null;
  truckGroundCount?: number;
  trailerGroundCount?: number;
  /** The report a posted `priorReview` cites. `null` = not found on this
   *  truck (wrong report, wrong tenant, or voided). */
  prior?: {
    id: string;
    templateId: string;
    defects: { id: string; sectionKey: string; itemKey: string }[];
  } | null;
} = {}) {
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    assertNoNestedOrgId(data);
    const itemsIn = (data.items as { create: Record<string, unknown>[] } | undefined)?.create ?? [];
    const defectsIn =
      (data.defects as { create: Record<string, unknown>[] } | undefined)?.create ?? [];
    return {
      id: "pti_new",
      type: data.type,
      truckId: data.truckId,
      trailerId: data.trailerId,
      tripId: data.tripId,
      truckLabelSnapshot: data.truckLabelSnapshot,
      trailerLabelSnapshot: data.trailerLabelSnapshot,
      equipmentLabel: data.equipmentLabel,
      shiftDate: data.shiftDate,
      odometer: data.odometer,
      startedAt: data.startedAt,
      completedAt: data.completedAt,
      durationSec: data.durationSec,
      hasDefects: data.hasDefects,
      safeToOperate: data.safeToOperate,
      status: data.status,
      items: itemsIn.map((i) => ({
        sectionKey: i.sectionKey,
        itemKey: i.itemKey,
        result: i.result,
        note: i.note,
      })),
      defects: defectsIn.map((d, idx) => ({
        id: `defect_${idx}`,
        sectionKey: d.sectionKey,
        itemKey: d.itemKey,
        severity: d.severity,
        status: "Open",
        note: d.note,
      })),
    };
  });
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: DRIVER, truckId: "truck_1", trailerId: "trailer_1" }]),
    $executeRaw: vi.fn(async () => 1),
    ptiSubmissionFence: { findUnique: vi.fn(async () => null) },
    orgConfig: { findMany: vi.fn(async () => opts.requireDefectPhoto === undefined ? [] : [
      { key: "pti.requireDefectPhoto", value: String(opts.requireDefectPhoto) },
    ]) },
    ptiInspection: {
      // ONE findFirst serves two callers: the clientMutationId replay lookup
      // and loadPtiPriorReviewTarget's truck-scoped prior-report read. Keyed
      // on the where clause, exactly as Prisma would route them.
      findFirst: vi.fn(async (args?: { where?: Record<string, unknown> }) =>
        args?.where && ("occurrenceKey" in args.where || "shiftDate" in args.where)
          ? (opts.occurrence ?? null)
          : args?.where && "priorFlag" in args.where
          ? null
          : args?.where && "clientMutationId" in args.where
            ? (opts.replay ?? null)
            : args?.where && "truckId" in args.where
              ? (opts.prior === undefined ? null : opts.prior)
              : (opts.replay ?? null)
      ),
      create,
    },
    ptiChecklistTemplate: {
      findFirst: vi.fn(
        async () =>
          opts.template === undefined
            ? { id: "tmpl_1", equipmentType: "CarHaulTruck", sections: SECTIONS }
            : opts.template
      ),
    },
    driver: { findFirst: vi.fn(async () => ({ trailerType: "CarHauler" })) },
    trip: {
      findMany: vi.fn(async () => [
        {
          id: "trip_1",
          truckId: "truck_1",
          trailerId: "trailer_1",
          truck: { unitNumber: "T-101" },
          trailer: { unitNumber: "C-7", trailerType: "CarHauler" },
        },
      ]),
    },
    load: { findMany: vi.fn(async () => []) },
    truck: { updateMany: vi.fn(async () => ({ count: opts.truckGroundCount ?? 1 })) },
    trailer: { updateMany: vi.fn(async () => ({ count: opts.trailerGroundCount ?? 1 })) },
    auditLog: { create: vi.fn(async () => ({})) },
    ptiPriorReview: { create: vi.fn(async () => ({ id: "review_1" })) },
  };
  return {
    tx: tx as unknown as Db,
    create,
    priorReviewCreate: tx.ptiPriorReview.create,
  };
}

export const baseInput = (overrides: Partial<PtiSubmitInput> = {}): PtiSubmitInput => ({
  clientMutationId: "cmid-abc12345",
  templateId: "tmpl_1",
  type: "PreTrip",
  truckId: "truck_1",
  trailerId: "trailer_1",
  tripId: "trip_1",
  odometer: 100_000,
  startedAt: new Date(Date.now() - 20 * 60_000),
  completedAt: new Date(Date.now() - 10 * 60_000),
  shiftDateOverride: null,
  timeZone: "UTC",
  priorReview: null,
  zoneTimings: null,
  items: [
    { sectionKey: "engine", itemKey: "oil_level", result: "Pass" },
    { sectionKey: "brakes", itemKey: "chambers", result: "Pass" },
  ],
  signatureKey: "documents/pti/org_a/2026/08/sig.png",
  // Existing business-rule cases carry evidence for their Fail answers;
  // policy tests explicitly pass photos:[] to exercise missing evidence.
  photos: (overrides.items ?? []).filter((item) => item.result === "Fail").map((item, index) => ({
    sectionKey: item.sectionKey,
    itemKey: item.itemKey,
    clientMutationId: `photo-mutation-${index}`,
    fileKey: `documents/pti/org_a/2026/09/evidence-${index}.jpg`,
  })),
  lat: null,
  lng: null,
  ip: null,
  userAgent: null,
  ...overrides,
});
