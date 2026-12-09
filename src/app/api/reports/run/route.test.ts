/**
 * POST /api/reports/run — route tests (P-C.2 summary mode + regression pin on the
 * row-level path).
 *
 * Seams (mirrors settings/route.test.ts): requireRole → fixed session;
 * checkRateLimit → ok; withOrg → runs the callback with a fake tx whose
 * `$queryRaw` (summary) / `load.findMany` (rows) we control. captureError
 * swallowed. The summary path lets us assert:
 *   - groupBy month+customer runs $queryRaw with a Prisma.Sql whose text carries
 *     NO user string and whose values carry the bound orgId/filter values;
 *   - the group-cap 400;
 *   - bigint coercion + overflow → 400 (never a truncated total);
 *   - empty groupBy → the row-level path is byte-identical (regression pin).
 */
import { vi, describe, it, expect, beforeEach } from "vitest";

const session = { orgId: "org_test", role: "accountant", email: "a@t.com", userId: "u1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ ok: true })),
  rateLimitedResponse: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

// withOrg runs its callback with a fake tx. $queryRaw + load.findMany are the two
// DB seams; each test sets their return / captures their args.
const queryRaw = vi.fn();
const findMany = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: (...a: unknown[]) => queryRaw(...a),
      load: { findMany: (...a: unknown[]) => findMany(...a) },
    }),
}));

import { NextRequest } from "next/server";
import { POST } from "./route";
import { GROUP_CAP } from "@/lib/report-aggregate";
import { requireRole } from "@/lib/require-role";

function post(body: unknown) {
  return new NextRequest("http://x/api/reports/run", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("summary mode (groupBy)", () => {
  it("month+customer: runs $queryRaw with a parameterized Sql (no user string in text)", async () => {
    queryRaw.mockResolvedValueOnce([
      { month: new Date("2026-01-01T00:00:00Z"), customer: "Acme", grossCents: BigInt(500000), driverPayCents: BigInt(350000), netCents: BigInt(150000), loadCount: BigInt(7) },
    ]);
    const res = await POST(post({
      fields: ["loadNumber"],
      filters: { status: ["Delivered"] },
      groupBy: ["month", "customer"],
    }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dims).toEqual(["month", "customer"]);
    expect(json.scope).toBe("directLoadsOnly");
    expect(json.groups).toEqual([
      { month: "2026-01-01", customer: "Acme", grossCents: 500000, driverPayCents: 350000, netCents: 150000, loadCount: 7 },
    ]);
    // Assert the composed Sql passed to $queryRaw is parameterized.
    const sql = queryRaw.mock.calls[0][0] as { text: string; values: unknown[] };
    expect(sql.text).not.toContain("org_test"); // orgId bound, not inlined
    expect(sql.text).not.toContain("Delivered"); // filter value bound, not inlined
    expect(sql.values).toContain("org_test");
    expect(sql.values).toContain("Delivered");
  });

  it("dedupes duplicate dims (month,month → month)", async () => {
    queryRaw.mockResolvedValueOnce([]);
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: ["month", "month"] }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.dims).toEqual(["month"]);
  });

  it("rejects an unknown dim with a 400 (zod enum — never reaches SQL)", async () => {
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: ["evil"] }));
    expect(res.status).toBe(400);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("rejects >2 dims with a 400", async () => {
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: ["month", "customer", "driver"] }));
    expect(res.status).toBe(400);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("group-cap: more than GROUP_CAP groups → 400 (never a partial total)", async () => {
    // Return GROUP_CAP+1 rows (the builder fetches CAP+1 to detect overflow).
    const many = Array.from({ length: GROUP_CAP + 1 }, (_, i) => ({
      month: new Date("2026-01-01T00:00:00Z"), customer: `c${i}`,
      grossCents: BigInt(1), driverPayCents: BigInt(0), netCents: BigInt(1), loadCount: BigInt(1),
    }));
    queryRaw.mockResolvedValueOnce(many);
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: ["customer"] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Too many groups/);
  });

  it("bigint overflow in a SUM → 400 (never silently truncates a total)", async () => {
    queryRaw.mockResolvedValueOnce([
      { month: new Date("2026-01-01T00:00:00Z"), grossCents: BigInt(Number.MAX_SAFE_INTEGER) + BigInt(10), driverPayCents: BigInt(0), netCents: BigInt(0), loadCount: BigInt(1) },
    ]);
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: ["month"] }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/out of range/);
  });
});

describe("row-level path (regression pin — empty/absent groupBy)", () => {
  const loadRow = {
    id: "l1", loadNumber: "L-1", status: "Delivered", origin: "A", destination: "B",
    vehicleInfo: null, vin: null, vehicleCount: 1, pickupDate: null, deliveryDate: null,
    createdAt: new Date("2026-01-01T00:00:00Z"), paymentTerms: null, paymentMethod: "BILL", customerName: "Acme",
    driver: null, customer: null, financials: null, compensation: null, order: null,
    assignedVehicles: [], codCollection: null,
    _count: { inspections: 0, documents: 0, operationsExceptions: 0 },
    tripLoads: [],
  };

  it("absent groupBy → load.findMany row path, NOT $queryRaw", async () => {
    findMany.mockResolvedValueOnce([loadRow]);
    const res = await POST(post({ fields: ["loadNumber", "status"], filters: {} }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toHaveProperty("rows");
    expect(json.count).toBe(1);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    expect(findMany.mock.calls[0][0].select.tripLoads.where).toEqual({
      orgId: "org_test",
      removedAt: null,
    });
  });

  it("empty groupBy array → row path (byte-identical to no groupBy)", async () => {
    findMany.mockResolvedValueOnce([loadRow]);
    const res = await POST(post({ fields: ["loadNumber"], filters: {}, groupBy: [] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("rows");
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it("tripId applies exact same-org active membership to query and selected context", async () => {
    findMany.mockResolvedValueOnce([]);
    const res = await POST(post({
      fields: ["loadNumber", "tripMovementProgress"],
      filters: { tripId: " trip-1 " },
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const query = findMany.mock.calls[0][0] as {
      where: { orgId: string; tripLoads: { some: Record<string, unknown> } };
      select: { tripLoads: { where: Record<string, unknown> } };
    };
    expect(query.where).toMatchObject({
      orgId: "org_test",
      tripLoads: {
        some: {
          orgId: "org_test",
          tripId: "trip-1",
          removedAt: null,
          trip: { is: { id: "trip-1", orgId: "org_test" } },
        },
      },
    });
    expect(query.select.tripLoads.where).toEqual({
      removedAt: null,
      orgId: "org_test",
      tripId: "trip-1",
    });
  });

  it("refuses tripId in direct-load-only summary mode instead of ignoring it", async () => {
    const res = await POST(post({
      fields: ["loadNumber"],
      filters: { tripId: "trip-1" },
      groupBy: ["customer"],
    }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Trip reports are row-level/);
    expect(queryRaw).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  /**
   * Defect D: a MoneyError raised while building ONE row escaped uncaught and
   * 500'd the whole report surface — one corrupt Trip compensation hid every
   * healthy Load. The report now answers 200 with that row's money as explicit
   * nulls (never 0) plus a surfaced notice.
   */
  it("degrades one row's unreconcilable money to 200 + explicit nulls + a notice", async () => {
    const corruptTrip = {
      id: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Completed",
      driver: { name: "Marcus" },
      truck: null,
      trailer: null,
      plannedMiles: 300,
      actualMiles: null,
      _count: { stops: 2, tripLoads: 1, movements: 1 },
      compensations: [{ grossBasisCents: 100_000, driverPayCents: 70_000, contributionCents: 1 }],
    };
    findMany.mockResolvedValueOnce([{
      ...loadRow,
      financials: {
        grossRate: 215_000, driverPay: null, netProfit: null,
        invoiceStatus: "Invoiced", invoiceNumber: "INV-1", dueDate: null, paidDate: null,
      },
      tripLoads: [{ trip: corruptTrip, movements: [{ status: "Delivered" }] }],
    }]);

    const res = await POST(post({ fields: ["loadNumber", "rate"], filters: { tripId: "trip-1" } }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.notices).toEqual([expect.stringMatching(/does not reconcile/)]);
    expect(json.rows[0].financials).toMatchObject({ grossRate: null, grossRateBasis: null });
    expect(json.rows[0].trip).toMatchObject({
      number: "TRIP-000001",
      grossCents: null,
      contributionCents: null,
    });
  });

  it("speaks ONE money vocabulary: a sibling row of the degraded Trip cannot quote Trip dollars", async () => {
    const trip = (contributionCents: number) => ({
      id: "trip-1",
      tripNumber: "TRIP-000001",
      status: "Completed",
      driver: null,
      truck: null,
      trailer: null,
      plannedMiles: 300,
      actualMiles: null,
      _count: { stops: 2, tripLoads: 2, movements: 2 },
      compensations: [{ grossBasisCents: 100_000, driverPayCents: 70_000, contributionCents }],
    });
    findMany.mockResolvedValueOnce([
      // A corrupt COD amount on one Load — a ROW-local money failure…
      {
        ...loadRow,
        id: "l1",
        paymentMethod: "COD",
        codCollection: { amountCents: -5_000, tripId: "trip-1" },
        tripLoads: [{ trip: trip(30_000), movements: [{ status: "Delivered" }] }],
      },
      // …and a healthy sibling that used to keep printing the Trip's dollars.
      {
        ...loadRow,
        id: "l2",
        tripLoads: [{ trip: trip(30_000), movements: [{ status: "Delivered" }] }],
      },
    ]);

    const res = await POST(post({ fields: ["loadNumber", "tripGross"], filters: { tripId: "trip-1" } }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.notices).toEqual([expect.stringMatching(/invalid COD evidence money/)]);
    for (const row of json.rows) {
      expect(row.trip).toMatchObject({ id: "trip-1", grossCents: null, payCents: null, contributionCents: null });
    }
    // The driver's report is preserved as unverified, never as "no report".
    expect(json.rows[0].tripEvidence).toMatchObject({
      codRequired: true,
      codReportedCents: null,
      codAmountUnverified: true,
      codOutsideTrip: false,
    });
  });

  it("captures a non-money failure as a 500 instead of leaking it", async () => {
    findMany.mockRejectedValueOnce(new Error("connection terminated"));
    const res = await POST(post({ fields: ["loadNumber"], filters: {} }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/Failed to run the report/);
  });

  it("rejects blank or oversized Trip ids before the database", async () => {
    for (const tripId of ["   ", "x".repeat(192)]) {
      const res = await POST(post({ fields: ["loadNumber"], filters: { tripId } }));
      expect(res.status).toBe(400);
    }
    expect(findMany).not.toHaveBeenCalled();
  });
});

/**
 * Phase C read-side pin (grafted from the sibling reporting-truth PR at merge,
 * rewritten onto this file's seams): the load WRITE schemas reject a
 * client-supplied "Overdue" (cron-owned, C-2), but the REPORT FILTER vocabulary
 * deliberately keeps the FULL union — filtering BY Overdue is always legal.
 * Pinned so a future "reuse the client-settable enum everywhere" refactor can't
 * silently 400 every saved template / filter chip that targets Overdue rows.
 */
describe("row-level filters — filter-by-Overdue stays legal (Phase C)", () => {
  it("accepts filters.invoiceStatus:['Overdue'] (200, not 400) and passes it to the WHERE", async () => {
    findMany.mockResolvedValueOnce([]);
    const res = await POST(post({ fields: ["loadNumber"], filters: { invoiceStatus: ["Overdue"] } }));
    expect(res.status).toBe(200);
    const where = (
      findMany.mock.calls[0][0] as {
        where: { order?: { is: { financials: { is: { invoiceStatus: { in: string[] } } } } } };
      }
    ).where;
    expect(where.order?.is.financials.is.invoiceStatus).toEqual({ in: ["Overdue"] });
  });

  it("still 400s a junk status value (enum-validated filter)", async () => {
    const res = await POST(post({ fields: ["loadNumber"], filters: { invoiceStatus: ["Refunded"] } }));
    expect(res.status).toBe(400);
  });
});
