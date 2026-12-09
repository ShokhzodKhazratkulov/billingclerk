import { describe, it, expect, vi, beforeEach } from "vitest";

// readInspectionDocument reads the inspection inside withOrg and the org header
// on bare prisma (bootstrap-exempt) — both mocked (invoice.test.ts pattern).
const withOrg = vi.fn();
const orgFindUnique = vi.fn();

vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/db", () => ({
  default: { organization: { findUnique: (...a: unknown[]) => orgFindUnique(...a) } },
}));

import { readInspectionDocument } from "./inspection-read";

const ORG = "org_a";

/** A full DB-shaped inspection row (include: photos/damages/load.driver). */
function dbRow(status: string) {
  return {
    id: "insp_1",
    orgId: ORG,
    loadId: "load_1",
    status,
    pickupOdometer: 42150,
    pickupConditions: "Dark,Rain",
    pickupComments: "clean overall",
    consignorName: "Jane Shipper",
    consignorPhone: "555-0100",
    consignorSignatureKey: "documents/inspections/org_a/2026/07/sig-consignor.png",
    pickupDriverSignatureKey: "documents/inspections/org_a/2026/07/sig-driver.png",
    pickupLat: 34.05,
    pickupLng: -118.24,
    pickupSignedAt: new Date("2026-07-06T15:00:00.000Z"),
    pickupSignedIp: "203.0.113.9",
    pickupSignedUserAgent: "Mobile Safari",
    pickupConditionNoDamageAt: new Date("2026-07-06T14:58:00.000Z"),
    deliveryConditionNoDamageAt: null,
    deliveryOdometer: null,
    deliveryConditions: null,
    consigneeException: null,
    consigneeName: null,
    consigneePhone: null,
    consigneeSignatureKey: null,
    keysCount: null,
    remotesCount: null,
    headrestsCount: null,
    deliveryLat: null,
    deliveryLng: null,
    deliverySignedAt: null,
    deliverySignedIp: null,
    deliverySignedUserAgent: null,
    voidedAt: null,
    voidReason: null,
    createdAt: new Date("2026-07-06T14:00:00.000Z"),
    updatedAt: new Date("2026-07-06T15:00:00.000Z"),
    photos: [
      { id: "ph_1", caption: "front left", phase: "Pickup", angle: "left", damageId: null },
      // A condition close-up: no angle slot, linked to the mark it documents.
      { id: "ph_2", caption: null, phase: "Pickup", angle: null, damageId: "dm_1" },
    ],
    damages: [
      // S4: a real Prisma row always carries the selected view/x/y columns
      // (null on a list-only entry, never undefined) — the fixture mirrors that,
      // and the same holds for the §7 anchorPhotoId link.
      {
        id: "dm_1",
        phase: "Pickup",
        code: "S",
        area: "left front door",
        note: null,
        view: null,
        x: null,
        y: null,
        anchorPhotoId: "ph_1",
      },
    ],
    load: {
      loadNumber: "L-4412",
      origin: "Los Angeles, CA",
      destination: "Phoenix, AZ",
      vehicleInfo: "2021 Honda Accord",
      vehicleColor: "Black",
      vehicleType: "Sedan",
      vin: "1HGCV1F34MA000000",
      driver: { name: "Mike Driver", phone: "555-0111" },
    },
  };
}

function mockReads(row: ReturnType<typeof dbRow> | null) {
  withOrg.mockImplementation((_org: string, cb: (tx: unknown) => unknown) =>
    cb({ loadInspection: { findFirst: vi.fn(async () => row) } })
  );
  orgFindUnique.mockResolvedValue({
    name: "JKX Logistics",
    address: "1 Carrier Way, Philadelphia, PA",
    phone: "555-0900",
    usDot: "1234567",
  });
}

beforeEach(() => {
  withOrg.mockReset();
  orgFindUnique.mockReset();
});

describe("readInspectionDocument — status guard (C-2 guessable-URL)", () => {
  it("not_found when no inspection exists in this org", async () => {
    mockReads(null);
    expect(await readInspectionDocument(ORG, "nope")).toEqual({ status: "not_found" });
  });

  it("Draft → not_ready (a never-signed BOL never renders)", async () => {
    mockReads(dbRow("Draft"));
    expect(await readInspectionDocument(ORG, "insp_1")).toEqual({ status: "not_ready" });
    // Guard fires BEFORE any header assembly work.
    expect(orgFindUnique).not.toHaveBeenCalled();
  });

  it("Voided → not_ready (a voided BOL is not a document either)", async () => {
    mockReads(dbRow("Voided"));
    expect(await readInspectionDocument(ORG, "insp_1")).toEqual({ status: "not_ready" });
  });
});

describe("readInspectionDocument — VM assembly (PickupSigned)", () => {
  it("assembles company/load/pickup/photos/damages with signature PRESENCE flags", async () => {
    mockReads(dbRow("PickupSigned"));
    const res = await readInspectionDocument(ORG, "insp_1");
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    const vm = res.vm;
    expect(vm.company).toEqual({
      name: "JKX Logistics",
      address: "1 Carrier Way, Philadelphia, PA",
      phone: "555-0900",
      usDot: "1234567",
    });
    expect(vm.load).toMatchObject({
      loadNumber: "L-4412",
      driverName: "Mike Driver",
      driverPhone: "555-0111",
      vehicleType: "Sedan",
      vin: "1HGCV1F34MA000000",
    });
    expect(vm.pickup.conditions).toEqual(["Dark", "Rain"]);
    expect(vm.pickup.signedAt).toBe("2026-07-06T15:00:00.000Z");
    expect(vm.delivery.signedAt).toBeNull();
    // The attestation has to survive the read as much as the write. This VM is
    // built FIELD BY FIELD, so a column added to the schema and forgotten here
    // never reaches the document and nothing anywhere says so — the printed
    // page just goes on making the old unbacked claim.
    expect(vm.pickup.conditionNoDamageAt).toBe("2026-07-06T14:58:00.000Z");
    // Null is NOT "clean" — it is "no condition review was recorded", which is
    // the truth about this unsigned delivery phase and about every legacy row.
    expect(vm.delivery.conditionNoDamageAt).toBeNull();
    // The condition links have to survive the read as well as the write: a
    // select that omits them leaves the printed BOL showing an unlinked mark
    // with every other gate green.
    expect(vm.photos).toEqual([
      { id: "ph_1", caption: "front left", phase: "Pickup", angle: "left", damageId: null },
      { id: "ph_2", caption: null, phase: "Pickup", angle: null, damageId: "dm_1" },
    ]);
    expect(vm.damages).toEqual([
      {
        id: "dm_1",
        phase: "Pickup",
        code: "S",
        area: "left front door",
        note: null,
        view: null,
        x: null,
        y: null,
        anchorPhotoId: "ph_1",
      },
    ]);
    // Presence booleans, not keys.
    expect(vm.signatures).toEqual({ consignor: true, pickupDriver: true, consignee: false });
  });

  it("NEVER leaks a storage key into the VM (audit #1: ids/booleans only)", async () => {
    mockReads(dbRow("Completed"));
    const res = await readInspectionDocument(ORG, "insp_1");
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    const serialized = JSON.stringify(res.vm);
    expect(serialized).not.toContain("fileKey");
    expect(serialized).not.toContain("SignatureKey");
    expect(serialized).not.toContain("documents/inspections/");
  });
});
