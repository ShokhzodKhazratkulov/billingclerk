import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R2-3/R1-F3 (X2 asymmetry): addVersionToSlot must refuse a Truck/Trailer
 * subject whose unit was archived after the slot was minted, mirroring
 * upsertSlotAndVersion's STEP 2. UNIT test (not a db test) because tree 1's
 * COMPLIANCE_CATALOG declares ZERO Truck/Trailer triples (see
 * compliance-subject-check.db.test.ts) — the DB's own
 * ComplianceDoc_catalog_check would refuse a real Truck row outright, so this
 * code path is only reachable once FLT-1 (tree #2) widens the catalog. The
 * catalog module is mocked here with one throwaway Truck entry so the shape
 * check (which runs before the subject check) can pass, letting this test
 * reach and exercise the new guard in isolation — a real Prisma transaction
 * would refuse the fixture before ever reaching it. `tx` is a plain object
 * stub exposing only the methods addVersionToSlot calls.
 */
const { complianceSpec, consentCategoryFor, isInternalCategory } = vi.hoisted(() => {
  const TEST_TRUCK_SPEC = {
    subjectType: "Truck" as const,
    category: "__TestTruckDoc",
    docClass: "Document" as const,
    label: "Test truck document",
    leadDays: 30,
    requiresConsent: null,
  };
  return {
    complianceSpec: vi.fn((subjectType: string, category: string) =>
      subjectType === "Truck" && category === "__TestTruckDoc" ? TEST_TRUCK_SPEC : null
    ),
    consentCategoryFor: vi.fn(() => null),
    isInternalCategory: vi.fn(() => false),
  };
});

vi.mock("./catalog", () => ({
  complianceSpec,
  consentCategoryFor,
  isInternalCategory,
}));
vi.mock("server-only", () => ({}));

import { addVersionToSlot } from "./write";

function fakeSlot(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "doc_1",
    orgId: "org_1",
    subjectType: "Truck",
    driverId: null,
    truckId: "truck_1",
    trailerId: null,
    docClass: "Document",
    category: "__TestTruckDoc",
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeTx(opts: { truckFindFirst: unknown }) {
  return {
    $queryRaw: vi.fn(async () => [fakeSlot()]),
    truck: { findFirst: vi.fn(async () => opts.truckFindFirst) },
    trailer: { findFirst: vi.fn(async () => null) },
    complianceDocVersion: {
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async (args: { data: Record<string, unknown> }) => ({
        id: "version_1",
        ...args.data,
      })),
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  complianceSpec.mockImplementation((subjectType: string, category: string) =>
    subjectType === "Truck" && category === "__TestTruckDoc"
      ? {
          subjectType: "Truck",
          category: "__TestTruckDoc",
          docClass: "Document",
          label: "Test truck document",
          leadDays: 30,
          requiresConsent: null,
        }
      : null
  );
  consentCategoryFor.mockReturnValue(null);
});

describe("addVersionToSlot — Truck/Trailer archived-unit guard (R2-3/R1-F3)", () => {
  it("404s subject-not-found when the slot's Truck was archived after the slot was minted", async () => {
    const tx = makeTx({ truckFindFirst: null }); // archived/missing
    const result = await addVersionToSlot(tx, "org_1", {
      docId: "doc_1",
      fields: { expiresOn: "2027-01-01" },
      fileKey: null,
      recordedByEmail: null,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.refusal).toEqual({ code: "subject-not-found", status: 404 });
    expect(tx.truck.findFirst).toHaveBeenCalledWith({
      where: { id: "truck_1", orgId: "org_1", archivedAt: null },
      select: { id: true },
    });
    expect(tx.complianceDocVersion.create).not.toHaveBeenCalled();
    expect(tx.complianceDocVersion.updateMany).not.toHaveBeenCalled();
  });

  it("proceeds to write a version when the Truck is still active (the guard does not over-refuse)", async () => {
    const tx = makeTx({ truckFindFirst: { id: "truck_1" } }); // active
    const result = await addVersionToSlot(tx, "org_1", {
      docId: "doc_1",
      fields: { expiresOn: "2027-01-01" },
      fileKey: null,
      recordedByEmail: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(tx.complianceDocVersion.create).toHaveBeenCalledTimes(1);
  });
});
