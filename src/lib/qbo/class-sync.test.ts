/**
 * QBO class-sync — unit tests for driver + truck Class tagging (P2-2, Phase B).
 *
 * Seam mirrors bill-sync.test.ts: the module talks to QBO through qboFetch
 * (@/lib/qbo/client), to the DB through withOrg (@/lib/with-org), and reads/writes
 * the truck-class map through @/lib/org-config. We mock all three (plus
 * @/lib/observe so a captured error never reaches Sentry) and drive withOrg's
 * callback with a fake tx so update/audit paths execute. logAction is NOT mocked —
 * it lands on the fake auditLog.create so we assert the recorded action there.
 *
 * The load-bearing property under test is the FAIL-SOFT contract: ensureDriverClass
 * returns null (never throws) on any QBO fault, and ensureTruckClasses never throws
 * and one bad truck doesn't stop the rest.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// --- QBO transport seam -----------------------------------------------------
const qboFetch = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  qboFetch: (...a: unknown[]) => qboFetch(...a),
}));

// --- Per-org config seam (truck-class map) ----------------------------------
const getOrgConfig = vi.fn();
const setOrgConfig = vi.fn();
vi.mock("@/lib/org-config", () => ({
  getOrgConfig: (...a: unknown[]) => getOrgConfig(...a),
  setOrgConfig: (...a: unknown[]) => setOrgConfig(...a),
}));

// --- Observability seam (swallow so nothing reaches Sentry) -----------------
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

// --- DB seam: withOrg(orgId, fn) runs fn with a fake tx ---------------------
const driverFindFirst = vi.fn();
const driverFindMany = vi.fn();
const driverUpdate = vi.fn();
const truckFindMany = vi.fn();
const auditCreate = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      driver: {
        findFirst: (...a: unknown[]) => driverFindFirst(...a),
        findMany: (...a: unknown[]) => driverFindMany(...a),
        update: (...a: unknown[]) => driverUpdate(...a),
      },
      truck: {
        findMany: (...a: unknown[]) => truckFindMany(...a),
      },
      auditLog: { create: (...a: unknown[]) => auditCreate(...a) },
    }),
}));

import { ensureDriverClass, ensureTruckClasses } from "./class-sync";

beforeEach(() => {
  qboFetch.mockReset();
  getOrgConfig.mockReset();
  setOrgConfig.mockReset();
  captureError.mockReset();
  driverFindFirst.mockReset();
  driverFindMany.mockReset();
  driverUpdate.mockReset();
  auditCreate.mockReset();
  auditCreate.mockResolvedValue({});
  driverUpdate.mockResolvedValue({});
  setOrgConfig.mockResolvedValue({});
});

// ---------------------------------------------------------------------------
describe("ensureDriverClass — resolve/create/short-circuit + fail-soft", () => {
  it("stored qboClassId short-circuits with NO network", async () => {
    driverFindFirst.mockResolvedValue({ id: "drv_1", name: "Ravshan", qboClassId: "CLS-EXISTING" });

    const id = await ensureDriverClass("org1", "drv_1");

    expect(id).toBe("CLS-EXISTING");
    expect(qboFetch).not.toHaveBeenCalled();
    expect(driverUpdate).not.toHaveBeenCalled();
  });

  it("adopts an existing QBO Class by Name and persists the mapping + audit", async () => {
    driverFindFirst
      .mockResolvedValueOnce({ id: "drv_1", name: "Ravshan", qboClassId: null })
      // ownership check: no OTHER driver owns the matched Class → adopt.
      .mockResolvedValueOnce(null);
    qboFetch.mockResolvedValueOnce({
      QueryResponse: { Class: [{ Id: "CLS-ADOPT", Name: "Ravshan" }] },
    });

    const id = await ensureDriverClass("org1", "drv_1");

    expect(id).toBe("CLS-ADOPT");
    // Exactly one QBO call — the Class query. No create POST.
    expect(qboFetch).toHaveBeenCalledTimes(1);
    expect(qboFetch.mock.calls.some((c) => String(c[1]) === "/class")).toBe(false);
    expect(driverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { qboClassId: "CLS-ADOPT" } })
    );
    const audit = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(audit.action).toBe("driver.qbo_class_linked");
    expect(audit.userId).toBe("system:qbo-sync");
    expect(String(audit.changes)).toContain('"adopted":true');
  });

  it("creates a Class when none matches, persists + audits adopted:false", async () => {
    driverFindFirst.mockResolvedValue({ id: "drv_1", name: "New Driver", qboClassId: null });
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} }) // no match
      .mockResolvedValueOnce({ Class: { Id: "CLS-NEW", Name: "New Driver" } }); // create

    const id = await ensureDriverClass("org1", "drv_1");

    expect(id).toBe("CLS-NEW");
    const createCall = qboFetch.mock.calls.find((c) => String(c[1]) === "/class")!;
    expect((createCall[2] as { method: string }).method).toBe("POST");
    const body = JSON.parse((createCall[2] as { body: string }).body);
    expect(body.Name).toBe("New Driver");
    expect(driverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { qboClassId: "CLS-NEW" } })
    );
    const audit = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(String(audit.changes)).toContain('"adopted":false');
  });

  it("does NOT collapse two same-named drivers onto one Class — mints a disambiguated one (F2)", async () => {
    driverFindFirst
      .mockResolvedValueOnce({ id: "drv_b234", name: "Jose Garcia", qboClassId: null })
      // ownership check finds ANOTHER driver already mapped to CLS-SHARED.
      .mockResolvedValueOnce({ id: "drv_a111" });
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Class: [{ Id: "CLS-SHARED", Name: "Jose Garcia" }] } })
      .mockResolvedValueOnce({ Class: { Id: "CLS-DISAMB" } }); // disambiguated create

    const id = await ensureDriverClass("org1", "drv_b234");

    expect(id).toBe("CLS-DISAMB");
    const createCall = qboFetch.mock.calls.find((c) => String(c[1]) === "/class")!;
    const body = JSON.parse((createCall[2] as { body: string }).body);
    expect(body.Name).toBe("Jose Garcia (b234)");
    expect(driverUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { qboClassId: "CLS-DISAMB" } })
    );
    const audit = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(String(audit.changes)).toContain('"adopted":false');
    expect(String(audit.changes)).toContain("Jose Garcia (b234)");
  });

  it("FAIL-SOFT: returns null (does NOT throw) on a QBO fault — push proceeds untagged", async () => {
    driverFindFirst.mockResolvedValue({ id: "drv_1", name: "Ravshan", qboClassId: null });
    // A non-Plus realm faults on the Class query.
    qboFetch.mockRejectedValueOnce(new Error("QBO API GET /query failed (400): Class not supported"));

    const id = await ensureDriverClass("org1", "drv_1");

    expect(id).toBeNull();
    expect(captureError).toHaveBeenCalled();
    const scope = (captureError.mock.calls[0][1] as { scope: string }).scope;
    expect(scope).toBe("qbo.ensureDriverClass");
    // No mapping persisted on the fail-soft path.
    expect(driverUpdate).not.toHaveBeenCalled();
  });

  it("FAIL-SOFT: returns null when the driver is missing (never throws)", async () => {
    driverFindFirst.mockResolvedValue(null);
    const id = await ensureDriverClass("org1", "missing");
    expect(id).toBeNull();
    expect(captureError).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe("ensureTruckClasses — ensure a Class per truck, cached, fail-soft", () => {
  it("creates a Class for each distinct new truck and writes the map ONCE", async () => {
    truckFindMany.mockResolvedValue([
      { unitNumber: "101" },
      { unitNumber: "102" },
      { unitNumber: "101" }, // duplicate — distinct set collapses it
    ]);
    getOrgConfig.mockResolvedValue(null); // no map yet
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} }) // Truck 101 query: none
      .mockResolvedValueOnce({ Class: { Id: "CLS-101" } }) // create 101
      .mockResolvedValueOnce({ QueryResponse: {} }) // Truck 102 query: none
      .mockResolvedValueOnce({ Class: { Id: "CLS-102" } }); // create 102

    await ensureTruckClasses("org1");

    // G6/L3-F7: pins the WHERE, not just the mocked return — a regression to
    // `where: { orgId }` (archived and unassigned trucks becoming QBO
    // Classes) would pass every OTHER assertion in this file unnoticed.
    expect(truckFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: "org1", archivedAt: null, drivers: { some: {} } } })
    );
    // Two creates (101, 102) — the duplicate 101 did not double-create.
    const creates = qboFetch.mock.calls.filter((c) => String(c[1]) === "/class");
    expect(creates).toHaveLength(2);
    // Single map write at the end, non-secret, carrying both trucks.
    expect(setOrgConfig).toHaveBeenCalledTimes(1);
    const [, key, value, isSecret] = setOrgConfig.mock.calls[0];
    expect(key).toBe("qbo_truck_class_refs");
    expect(isSecret).toBe(false);
    expect(JSON.parse(value as string)).toEqual({ "101": "CLS-101", "102": "CLS-102" });
  });

  it("skips a truck already in the cached map (NO network for it)", async () => {
    truckFindMany.mockResolvedValue([{ unitNumber: "101" }, { unitNumber: "102" }]);
    getOrgConfig.mockResolvedValue(JSON.stringify({ "101": "CLS-101" })); // 101 cached
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} }) // Truck 102 query
      .mockResolvedValueOnce({ Class: { Id: "CLS-102" } }); // create 102

    await ensureTruckClasses("org1");

    // No query/create ever mentioned Truck 101.
    const touched101 = qboFetch.mock.calls.some((c) =>
      String(c[1]).includes(encodeURIComponent("Truck 101"))
    );
    expect(touched101).toBe(false);
    const value = setOrgConfig.mock.calls[0][2] as string;
    expect(JSON.parse(value)).toEqual({ "101": "CLS-101", "102": "CLS-102" });
  });

  it("no write when nothing changed (all trucks already mapped)", async () => {
    truckFindMany.mockResolvedValue([{ unitNumber: "101" }]);
    getOrgConfig.mockResolvedValue(JSON.stringify({ "101": "CLS-101" }));

    await ensureTruckClasses("org1");

    expect(qboFetch).not.toHaveBeenCalled();
    expect(setOrgConfig).not.toHaveBeenCalled();
  });

  it("FAIL-SOFT per truck: one bad truck does NOT stop the others; still one map write", async () => {
    truckFindMany.mockResolvedValue([{ unitNumber: "101" }, { unitNumber: "102" }]);
    getOrgConfig.mockResolvedValue(null);
    qboFetch
      .mockRejectedValueOnce(new Error("QBO fault on Truck 101")) // 101 query throws
      .mockResolvedValueOnce({ QueryResponse: {} }) // 102 query ok
      .mockResolvedValueOnce({ Class: { Id: "CLS-102" } }); // create 102

    await ensureTruckClasses("org1");

    // The 101 fault was captured but 102 still resolved.
    expect(captureError).toHaveBeenCalled();
    expect(setOrgConfig).toHaveBeenCalledTimes(1);
    const value = setOrgConfig.mock.calls[0][2] as string;
    expect(JSON.parse(value)).toEqual({ "102": "CLS-102" });
  });

  it("no drivers with trucks → no network, no write, no throw", async () => {
    truckFindMany.mockResolvedValue([]); // no truck has any linked driver

    await ensureTruckClasses("org1");

    expect(qboFetch).not.toHaveBeenCalled();
    expect(setOrgConfig).not.toHaveBeenCalled();
  });

  it("FAIL-SOFT: a corrupt cached map is treated as empty (re-resolves, never throws)", async () => {
    truckFindMany.mockResolvedValue([{ unitNumber: "101" }]);
    getOrgConfig.mockResolvedValue("{not json"); // corrupt
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} })
      .mockResolvedValueOnce({ Class: { Id: "CLS-101" } });

    await ensureTruckClasses("org1");

    const value = setOrgConfig.mock.calls[0][2] as string;
    expect(JSON.parse(value)).toEqual({ "101": "CLS-101" });
  });
});
