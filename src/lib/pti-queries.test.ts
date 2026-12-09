import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getPtiToday } from "./pti-queries";
import { PTI_TEMPLATE_CONTENT_VERSION } from "./pti-templates";
import type { Db } from "./pti-db";
import type { MobileContext } from "@/lib/mobile/context";

/**
 * getPtiToday's equipmentEmptyReason threading.
 *
 * OWNER RULING 2026-09-08: "PTI is when a driver inspects his truck and
 * trailer." The rig is offered whenever the driver's linked truck is usable,
 * dispatched work or not, so `no_active_job` no longer exists and the ONLY
 * empty reason left is an unusable rig link. The inverted case below (truck
 * fine, nothing dispatched) is the one this slice changed: it used to report
 * no_active_job and now returns the truck as an option.
 */

const ORG = "org_a";
const DRIVER = "driver_1";

const ACTOR: MobileContext = {
  userId: "user_1",
  email: "driver@example.com",
  orgId: ORG,
  role: "driver",
  driverId: DRIVER,
};

const TEMPLATE_ROW = {
  id: "tmpl_1",
  equipmentType: "CarHaulTruck",
  name: "Car Hauler Pre/Post-Trip",
  version: 1,
  contentVersion: 2,
  isActive: true,
  sections: [],
};

/** The row an org seeded BEFORE 2026-09-09 still holds — and the row a
 *  queued offline draft still names. It stays ACTIVE for one release. */
const V1_TEMPLATE_ROW = {
  ...TEMPLATE_ROW,
  id: "tmpl_v1",
  version: 1,
  contentVersion: 1,
};

const V2_TEMPLATE_ROW = {
  ...TEMPLATE_ROW,
  id: "tmpl_v2",
  version: 2,
  contentVersion: 2,
};

/** A generation older than the window allows. If v1 retirement ever slips,
 *  rows like this must NOT keep accumulating in the home-screen payload. */
const ANCIENT_TEMPLATE_ROW = {
  ...TEMPLATE_ROW,
  id: "tmpl_ancient",
  version: 0,
  contentVersion: 0,
};

function fakeTx(
  opts: {
    driverTruckId?: string | null;
    driverTruckActive?: boolean;
    trip?: boolean;
    direct?: boolean;
    /** Model the C-65 window: the org's newest row is still v1 content, so
     *  ensureActivePtiTemplate seeds v2 and BOTH stay active. */
    staleContent?: boolean;
    photoPolicy?: string;
  } = {}
): Db {
  const {
    driverTruckId = "truck_1",
    driverTruckActive = true,
    trip = false,
    direct = false,
    staleContent = false,
  } = opts;

  const driverRow = {
    trailerType: null,
    truckId: driverTruckId,
    trailerId: driverTruckId ? "trailer_1" : null,
    truck: driverTruckId
      ? {
          unitNumber: "T-1",
          status: driverTruckActive ? "Active" : "OutOfService",
          archivedAt: null,
        }
      : null,
    trailer: driverTruckId
      ? { unitNumber: "TR-1", trailerType: "CarHauler", status: "Active", archivedAt: null }
      : null,
  };

  const tx = {
    orgConfig: { findMany: vi.fn(async () => opts.photoPolicy === undefined ? [] : [{ key: "pti.requireDefectPhoto", value: opts.photoPolicy }]) },
    loadWorkflow: { findMany: vi.fn(async () => []) },
    tripStop: { findMany: vi.fn(async () => []) },
    driver: { findFirst: vi.fn(async () => driverRow) },
    trip: {
      findMany: vi.fn(async () =>
        trip
          ? [
              {
                id: "trip_1",
                truckId: "truck_trip",
                trailerId: null,
                truck: { unitNumber: "T-9" },
                trailer: null,
              },
            ]
          : []
      ),
    },
    load: { findMany: vi.fn(async () => (direct ? [{ id: "load_1" }] : [])) },
    ptiChecklistTemplate: {
      findFirst: vi.fn(async () => (staleContent ? V1_TEMPLATE_ROW : TEMPLATE_ROW)),
      // Only reached if the seed's contentVersion check decides the org's
      // newest row is a stale generation.
      create: vi.fn(async () => V2_TEMPLATE_ROW),
      // Models the REAL query, not a canned answer: the mock applies the
      // contentVersion floor from the where clause, so a test that expects a
      // row to be excluded actually exercises the predicate getPtiToday
      // emits. A mock that ignored `where` would pass no matter what the
      // query asked for (memory: a guard must read the code it guards).
      findMany: vi.fn(async (args?: { where?: { contentVersion?: { gte?: number } } }) => {
        const floor = args?.where?.contentVersion?.gte ?? Number.NEGATIVE_INFINITY;
        const rows = staleContent
          ? [V2_TEMPLATE_ROW, V1_TEMPLATE_ROW, ANCIENT_TEMPLATE_ROW]
          : [TEMPLATE_ROW];
        return rows.filter((row) => row.contentVersion >= floor);
      }),
    },
    ptiInspection: {
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
  };
  return tx as unknown as Db;
}

describe("getPtiToday — equipmentEmptyReason", () => {
  it("omits the reason entirely when the driver has an assigned rig", async () => {
    const tx = fakeTx({ direct: true });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.equipmentOptions.length).toBeGreaterThan(0);
    expect(result).not.toHaveProperty("equipmentEmptyReason");
  });

  it("reports no_truck_linked when the driver has no truck linked at all", async () => {
    const tx = fakeTx({ driverTruckId: null });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result).toMatchObject({
      ok: true,
      equipmentOptions: [],
      equipmentEmptyReason: "no_truck_linked",
    });
  });

  // 2026-09-09: this used to report the generic no_truck_linked, which sent
  // the driver to dispatch for a problem only the SHOP can clear (C-26). The
  // fixture's inactive truck is OutOfService — the reason now says so.
  it("reports unit_out_of_service when the driver's linked truck is grounded", async () => {
    const tx = fakeTx({ driverTruckActive: false });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result).toMatchObject({
      ok: true,
      equipmentOptions: [],
      equipmentEmptyReason: "unit_out_of_service",
    });
  });

  // A dispatched load is not what unlocks the rig — the truck link is. This
  // case used to be described as "the direct-load branch never fires"; the
  // branch no longer exists, and the answer is the same.
  it("reports no_truck_linked when a direct load exists but the truck link is missing", async () => {
    const tx = fakeTx({ driverTruckId: null, direct: true });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result).toMatchObject({
      ok: true,
      equipmentOptions: [],
      equipmentEmptyReason: "no_truck_linked",
    });
  });

  // THE INVERSION (D-2026-0908-33). A linked, Active truck and nothing
  // dispatched: the driver still gets his rig, and the card can no longer
  // render "No active load or trip" over a Today screen that lists work.
  it("offers the linked truck with no active trip or direct load, and names no reason", async () => {
    const tx = fakeTx();
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.equipmentOptions).toHaveLength(1);
    expect(result.equipmentOptions[0]).toMatchObject({ truckId: "truck_1", tripId: null });
    expect(result).not.toHaveProperty("equipmentEmptyReason");
  });
});

/**
 * F1 (wave-3 review, HIGH). The C-65 window keeps v1 ACTIVE alongside v2 for
 * one release so a phone that went offline holding a v1 draft can still
 * submit it — but the client resolves a queued draft's `templateId` against
 * `today.templates`. Returning only the newest row stranded exactly those
 * drafts: the queued submission could never find its template, sat in
 * PendingLocalState forever, and a SIGNED inspection never reached the
 * server. Both ids must be on the wire for the length of the window.
 */
describe("getPtiToday — every active template rides the window", () => {
  it("returns BOTH the v1 and the v2 template after the reseed, newest first", async () => {
    const tx = fakeTx({ staleContent: true });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.templates.map((t) => t.id)).toEqual(["tmpl_v2", "tmpl_v1"]);
    expect(result.templates.map((t) => t.contentVersion)).toEqual([2, 1]);
  });

  it("still points the equipment option and the default at the NEWEST", async () => {
    const tx = fakeTx({ staleContent: true });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    if (!result.ok) throw new Error("expected ok");
    expect(result.template.id).toBe("tmpl_v2");
    expect(result.equipmentOptions[0]?.templateId).toBe("tmpl_v2");
  });

  /** BOUNDED WINDOW. Two generations is what a queued draft can possibly
   *  name; anything older is dead weight on every driver's home screen. */
  it("excludes a THIRD, older active generation", async () => {
    const tx = fakeTx({ staleContent: true });
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    if (!result.ok) throw new Error("expected ok");
    expect(result.templates.map((t) => t.id)).not.toContain("tmpl_ancient");
    expect(result.templates).toHaveLength(2);
  });

  it("asks the database for the current and previous generation only", async () => {
    const tx = fakeTx({ staleContent: true });
    await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    const call = (
      tx as unknown as {
        ptiChecklistTemplate: { findMany: { mock: { calls: unknown[][] } } };
      }
    ).ptiChecklistTemplate.findMany.mock.calls.at(0)?.at(0);
    expect(call).toMatchObject({
      where: {
        isActive: true,
        contentVersion: { gte: PTI_TEMPLATE_CONTENT_VERSION - 1 },
      },
    });
  });

  it("does not duplicate the row when nothing needed reseeding", async () => {
    const tx = fakeTx();
    const result = await getPtiToday(ACTOR, { timeZone: "UTC" }, tx);
    if (!result.ok) throw new Error("expected ok");
    expect(result.templates.map((t) => t.id)).toEqual(["tmpl_1"]);
  });
});


describe("getPtiToday — authoritative photo policy", () => {
  it.each([[undefined, true], ["false", false], ["true", true], ["corrupt", true]])("projects %s as %s", async (photoPolicy, expected) => {
    const result = await getPtiToday(ACTOR, { timeZone: "America/New_York" }, fakeTx({ photoPolicy }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.requireDefectPhoto).toBe(expected);
  });
});
