import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { listAccidents, registerRows } from "./read";

function row(
  id: string,
  scope: {
    operatedOnPublicRoadInCommerce: boolean | null;
    excludedActivityOnly: boolean | null;
  }
) {
  return {
    id,
    accidentNumber: `ACC-2026-${id}`,
    occurredOn: new Date("2026-08-30T00:00:00.000Z"),
    occurredTime: null,
    state: "OK",
    city: "Tulsa",
    locationNote: null,
    driverId: null,
    driverNameSnapshot: "Driver Snapshot",
    truckId: null,
    trailerId: null,
    tripId: null,
    loadId: null,
    fatalities: 0,
    injuries: 1,
    towAway: false,
    hazmatRelease: false,
    driverCondition: "NoInjuries",
    policeAgency: null,
    policeReportNumber: null,
    driverReceivedMovingTrafficCitationWithin32Hours: false,
    operatedOnPublicRoadInCommerce:
      scope.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive: null,
    excludedActivityOnly: scope.excludedActivityOnly,
    drugTestRequired: false,
    drugTestCompletedOn: null,
    preventability: null,
    cargoVinSnapshot: null,
    narrative: null,
    archivedAt: null,
    version: 0,
    recordedByEmail: null,
    createdAt: new Date("2026-08-30T01:00:00.000Z"),
    updatedAt: new Date("2026-08-30T01:00:00.000Z"),
    truck: null,
    trailer: null,
    trip: null,
    load: null,
    policeReportVersion: null,
    policeReports: [],
    _count: { claims: 0 },
  };
}

const definite = row("0001", {
  operatedOnPublicRoadInCommerce: true,
  excludedActivityOnly: false,
});
const unknown = row("0002", {
  operatedOnPublicRoadInCommerce: null,
  excludedActivityOnly: false,
});
const outOfScope = row("0003", {
  operatedOnPublicRoadInCommerce: false,
  excludedActivityOnly: false,
});

function txWith(rows: unknown[]) {
  return {
    accident: {
      findMany: vi.fn().mockResolvedValue(rows),
      findFirst: vi.fn(),
    },
  };
}

describe("accident read regulatory filters", () => {
  it("default recordable export includes only definite §390.5 rows", async () => {
    const rows = await registerRows(
      txWith([definite, unknown, outOfScope]) as never,
      "org_1",
      {
        from: new Date("2025-08-30T00:00:00.000Z"),
        to: new Date("2026-08-30T00:00:00.000Z"),
      },
      true
    );
    expect(rows.map((item) => item.id)).toEqual(["0001"]);
  });

  it("boolean list filters never collapse NeedsReview into yes or no", async () => {
    const all = [definite, unknown, outOfScope];
    const recordable = await listAccidents(txWith(all) as never, "org_1", {
      includeArchived: false,
      take: 50,
      recordable: true,
    });
    const notRecordable = await listAccidents(txWith(all) as never, "org_1", {
      includeArchived: false,
      take: 50,
      recordable: false,
    });
    expect(recordable.items.map((item) => item.id)).toEqual(["0001"]);
    expect(notRecordable.items.map((item) => item.id)).toEqual(["0003"]);
  });

  it("projects every accident-specific report attachment", async () => {
    const withHistory = {
      ...definite,
      policeReports: [
        {
          attachedAt: new Date("2026-08-31T02:00:00.000Z"),
          docVersion: {
            id: "version_2",
            filename: "insurer.pdf",
            recordedByEmail: "dispatcher@example.test",
            createdAt: new Date("2026-08-31T02:00:00.000Z"),
          },
        },
        {
          attachedAt: new Date("2026-08-30T02:00:00.000Z"),
          docVersion: {
            id: "version_1",
            filename: "police.pdf",
            recordedByEmail: "admin@example.test",
            createdAt: new Date("2026-08-30T02:00:00.000Z"),
          },
        },
      ],
    };
    const rows = await registerRows(
      txWith([withHistory]) as never,
      "org_1",
      {
        from: new Date("2025-08-30T00:00:00.000Z"),
        to: new Date("2026-08-30T00:00:00.000Z"),
      },
      false
    );
    expect(rows[0]?.policeReports.map((report) => report.versionId)).toEqual([
      "version_2",
      "version_1",
    ]);
  });
});
