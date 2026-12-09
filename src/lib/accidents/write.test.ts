import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lockAccident: vi.fn(),
  resolveSubjects: vi.fn(),
  snapshotCargo: vi.fn(),
  countLiveClaims: vi.fn(),
  logAction: vi.fn(),
  allocateAccidentNumber: vi.fn(),
  upsertSlotAndVersion: vi.fn(),
  resolveStorageWriteIntentInTx: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("./write-support", () => ({
  lockAccident: mocks.lockAccident,
  resolveSubjects: mocks.resolveSubjects,
  snapshotCargo: mocks.snapshotCargo,
}));
vi.mock("@/lib/claims/claim-evidence-guard", () => ({
  countLiveClaimsCitingAccident: mocks.countLiveClaims,
}));
vi.mock("@/lib/audit", () => ({ logAction: mocks.logAction }));
vi.mock("./accident-numbering", () => ({
  allocateAccidentNumber: mocks.allocateAccidentNumber,
}));
vi.mock("@/lib/compliance/write", () => ({
  upsertSlotAndVersion: mocks.upsertSlotAndVersion,
}));
vi.mock("@/lib/storage-write-intent", () => ({
  resolveStorageWriteIntentInTx: mocks.resolveStorageWriteIntentInTx,
}));

import {
  attachPoliceReport,
  setAccidentArchived,
  updateAccident,
} from "./write";

const actor = {
  session: {
    orgId: "org_1",
    role: "admin",
    email: "admin@example.com",
    userId: "user_1",
  },
  route: "test.accidents",
};

const locked = {
  id: "acc_1",
  orgId: "org_1",
  accidentNumber: "ACC-2026-0001",
  createRequestId: "request_1",
  createFingerprint: `v1:${"0".repeat(64)}`,
  occurredOn: new Date("2026-08-30T00:00:00Z"),
  occurredTime: null,
  state: "OK",
  city: "Tulsa",
  locationNote: null,
  driverId: "driver_1",
  driverNameSnapshot: "Original Driver",
  truckId: "truck_1",
  trailerId: null,
  tripId: null,
  loadId: "load_1",
  fatalities: 0,
  injuries: 0,
  towAway: false,
  hazmatRelease: false,
  driverCondition: "NoInjuries",
  policeAgency: null,
  policeReportNumber: "R-1",
  driverReceivedMovingTrafficCitationWithin32Hours: false,
  operatedOnPublicRoadInCommerce: true,
  part382CoveredAndSafetySensitive: true,
  excludedActivityOnly: false,
  drugTestRequired: false,
  drugTestCompletedOn: null,
  preventability: null,
  cargoVinSnapshot: null,
  narrative: null,
  policeReportVersionId: null,
  archivedAt: null,
  version: 0,
};

function makeTx() {
  const update = vi.fn(async (args: { data: Record<string, unknown> }) => ({
    ...locked,
    ...args.data,
  }));
  const createPoliceReport = vi.fn(async () => ({ id: "link_1" }));
  return {
    tx: {
      accident: { update },
      accidentPoliceReport: { create: createPoliceReport },
    },
    update,
    createPoliceReport,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.lockAccident.mockResolvedValue({ ...locked });
  mocks.resolveSubjects.mockResolvedValue({
    ok: true,
    ids: {
      driverId: locked.driverId,
      truckId: locked.truckId,
      trailerId: locked.trailerId,
      tripId: locked.tripId,
      loadId: locked.loadId,
    },
    driverName: locked.driverNameSnapshot,
  });
  mocks.countLiveClaims.mockResolvedValue(0);
  mocks.logAction.mockResolvedValue(undefined);
});

describe("accident writer safety", () => {
  it("burns the number by refusing a cross-year occurredOn correction", async () => {
    const { tx, update } = makeTx();
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { occurredOn: "2027-01-01" },
      actor as never,
      true
    );
    expect(result).toEqual({
      ok: false,
      refusal: {
        code: "accident-year-immutable",
        status: 409,
        detail: { currentYear: 2026, requestedYear: 2027 },
      },
    });
    expect(mocks.countLiveClaims).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses even a same-year occurredOn correction while a live claim cites the accident", async () => {
    const { tx, update } = makeTx();
    mocks.countLiveClaims.mockResolvedValue(2);
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { occurredOn: "2026-08-31" },
      actor as never,
      true
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: "accident-has-live-claims",
        status: 409,
        detail: { liveClaims: 2 },
      },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("allows a same-year correction with no live claim and never renumbers", async () => {
    const { tx, update } = makeTx();
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { occurredOn: "2026-08-31" },
      actor as never,
      true
    );
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          occurredOn: new Date("2026-08-31T00:00:00Z"),
          version: 1,
        }),
      })
    );
    expect(mocks.allocateAccidentNumber).not.toHaveBeenCalled();
  });

  it("derives a newly required drug test when the patch did not explicitly claim false", async () => {
    const { tx, update } = makeTx();
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { injuries: 1, driverReceivedMovingTrafficCitationWithin32Hours: true },
      actor as never,
      true
    );
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ drugTestRequired: true }),
      })
    );
  });

  it("refuses an explicit false that the §382.303 rule overrides", async () => {
    const { tx, update } = makeTx();
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      {
        injuries: 1,
        driverReceivedMovingTrafficCitationWithin32Hours: true,
        drugTestRequired: false,
      },
      actor as never,
      true
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "drug-test-required-by-rule", status: 422 },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("clears a requirement that existed only because the old federal rule fired", async () => {
    const { tx, update } = makeTx();
    mocks.lockAccident.mockResolvedValue({
      ...locked,
      injuries: 1,
      driverReceivedMovingTrafficCitationWithin32Hours: true,
      drugTestRequired: true,
    });
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { operatedOnPublicRoadInCommerce: false },
      actor as never,
      true
    );
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ drugTestRequired: false }),
      })
    );
  });

  it("preserves a genuine carrier-policy requirement from an old non-trigger", async () => {
    const { tx, update } = makeTx();
    mocks.lockAccident.mockResolvedValue({
      ...locked,
      drugTestRequired: true,
    });
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { city: "Oklahoma City" },
      actor as never,
      true
    );
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ drugTestRequired: true }),
      })
    );
  });

  it("refuses a recordable update without city/town and State", async () => {
    const { tx, update } = makeTx();
    mocks.lockAccident.mockResolvedValue({ ...locked, city: null, state: null });
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { injuries: 1 },
      actor as never,
      true
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "accident-location-required", status: 422 },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("does not derive a controlled-substances test for a fatal driver", async () => {
    const { tx, update } = makeTx();
    mocks.resolveSubjects.mockResolvedValue({
      ok: true,
      ids: {
        driverId: locked.driverId,
        truckId: locked.truckId,
        trailerId: locked.trailerId,
        tripId: locked.tripId,
        loadId: locked.loadId,
      },
      driverName: locked.driverNameSnapshot,
    });
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      { driverCondition: "Fatality", fatalities: 1 },
      actor as never,
      true
    );
    expect(result.ok).toBe(true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ drugTestRequired: false }),
      })
    );
  });

  it("refuses carrier-policy testing without an identified surviving driver", async () => {
    const { tx, update } = makeTx();
    mocks.resolveSubjects.mockResolvedValue({
      ok: true,
      ids: {
        driverId: null,
        truckId: locked.truckId,
        trailerId: locked.trailerId,
        tripId: locked.tripId,
        loadId: locked.loadId,
      },
      driverName: null,
    });
    const result = await updateAccident(
      tx as never,
      "org_1",
      "acc_1",
      0,
      {
        driverId: null,
        driverNameSnapshot: null,
        drugTestRequired: true,
      },
      actor as never,
      true
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: {
        code: "drug-test-driver-ineligible",
        status: 422,
        detail: { reason: "driver-required" },
      },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses archive while live claims cite the accident", async () => {
    const { tx, update } = makeTx();
    mocks.countLiveClaims.mockResolvedValue(1);
    const result = await setAccidentArchived(
      tx as never,
      "org_1",
      "acc_1",
      0,
      true,
      actor as never
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "accident-has-live-claims", status: 409 },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("opts into the internal filing and receipts the dedicated storage intent atomically", async () => {
    const { tx, createPoliceReport } = makeTx();
    mocks.upsertSlotAndVersion.mockResolvedValue({
      ok: true,
      doc: { id: "doc_1" },
      version: { id: "version_1", filename: "report.pdf" },
      supersededVersionId: null,
    });
    mocks.resolveStorageWriteIntentInTx.mockResolvedValue(undefined);

    const result = await attachPoliceReport(
      tx as never,
      "org_1",
      "acc_1",
      0,
      {
        fileKey: "documents/compliance-docs/org_1/2026/08/report.pdf",
        filename: "report.pdf",
      },
      actor as never
    );
    expect(result.ok).toBe(true);
    expect(mocks.upsertSlotAndVersion).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      expect.objectContaining({
        subject: { type: "Org" },
        category: "AccidentReport",
        allowInternal: true,
      })
    );
    expect(mocks.resolveStorageWriteIntentInTx).toHaveBeenCalledWith(
      expect.anything(),
      "org_1",
      "documents/compliance-docs/org_1/2026/08/report.pdf",
      "accident-police-report"
    );
    expect(createPoliceReport).toHaveBeenCalledWith({
      data: {
        orgId: "org_1",
        accidentId: "acc_1",
        docVersionId: "version_1",
      },
    });
  });
});
