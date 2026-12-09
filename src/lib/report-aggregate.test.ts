/**
 * Report aggregation SQL builder (P-C.2) — unit tests. This is the #1
 * adversarial-review target of the PR, so the tests are heavy on the injection
 * contract: the ONLY structural user input (group-by dimension keys) maps
 * through a fixed whitelist of Prisma.Sql fragments, and every filter VALUE binds
 * as a parameter (lands in `.values`, never `.text`).
 *
 * buildAggregateSql / coerceCents / toAggGroup are all PURE (no db/network), so
 * they're tested directly. A composed Prisma.Sql exposes `.text` (the query with
 * $1,$2,… placeholders) and `.values` (the bound params) — we assert user strings
 * appear ONLY in `.values`.
 */
import { describe, it, expect } from "vitest";
import {
  AGG_DIMS,
  AGG_DIMENSIONS,
  buildAggregateSql,
  coerceCents,
  toAggGroup,
  GROUP_CAP,
  type AggDim,
  type AggRawRow,
} from "./report-aggregate";
import { MoneyError } from "./money";

describe("AGG_DIMENSIONS whitelist", () => {
  it("has a spec for every AGG_DIM and no extras", () => {
    expect(Object.keys(AGG_DIMENSIONS).sort()).toEqual([...AGG_DIMS].sort());
  });

  it("every dim's SELECT/GROUP fragment is a Prisma.Sql with no bound values (fixed text)", () => {
    for (const dim of AGG_DIMS) {
      const spec = AGG_DIMENSIONS[dim];
      // The dimension fragments are hand-authored constants — they must carry NO
      // parameter values (nothing user-derived is ever interpolated into them).
      expect(spec.select.values).toEqual([]);
      expect(spec.group.values).toEqual([]);
      expect(typeof spec.select.text).toBe("string");
    }
  });
});

describe("buildAggregateSql — injection defense", () => {
  const ORG = "org_test";

  it("binds orgId as a parameter, never inlined in the text", () => {
    const sql = buildAggregateSql(ORG, ["month"], {});
    expect(sql.text).not.toContain(ORG); // never in the SQL text
    expect(sql.values).toContain(ORG); // always a bound param
  });

  it("excludes active Trip members so gross, pay, and contribution share one direct-load population", () => {
    const sql = buildAggregateSql(ORG, ["month"], {});
    expect(sql.text).toContain('NOT EXISTS');
    expect(sql.text).toContain('FROM "TripLoad"');
    expect(sql.text).toContain('"TripLoad"."removedAt" IS NULL');
    expect(sql.text).toContain('"TripLoad"."loadId" = "Load"."id"');
  });

  it("binds status/invoiceStatus/driverId filter VALUES as params (never in text)", () => {
    const attack = "x'); DROP TABLE \"Load\";--";
    const sql = buildAggregateSql(ORG, ["customer"], {
      status: ["Delivered", attack],
      invoiceStatus: ["Paid"],
      driverId: attack,
    });
    // The malicious string must NEVER appear in the composed SQL text.
    expect(sql.text).not.toContain(attack);
    expect(sql.text).not.toContain("DROP TABLE");
    // It must appear in the bound values (harmless as a parameter).
    expect(sql.values).toContain(attack);
    expect(sql.values).toContain("Delivered");
    expect(sql.values).toContain("Paid");
  });

  it("date bounds bind as Date parameters, not inlined literals", () => {
    const sql = buildAggregateSql(ORG, ["month"], {
      createdFrom: "2026-01-01", createdTo: "2026-01-31",
      deliveredFrom: "2026-02-01", deliveredTo: "2026-02-28",
    });
    const dates = sql.values.filter((v) => v instanceof Date) as Date[];
    expect(dates.length).toBe(4);
    // UTC day-boundary convention (matches buildWhere): from 00:00, to 23:59:59.999.
    expect(dates[0].toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(dates[1].toISOString()).toBe("2026-01-31T23:59:59.999Z");
    // No date string leaked into the text.
    expect(sql.text).not.toContain("2026-01-01");
  });

  it("the ONLY structural input (dims) comes from the whitelist — text uses fixed fragments", () => {
    const sql = buildAggregateSql(ORG, ["month", "customer"], {});
    // The composed text contains our fixed fragments (DATE_TRUNC, customerName),
    // the placeholder for orgId, the fixed SUM/COUNT, and the LIMIT.
    expect(sql.text).toContain("DATE_TRUNC('month'");
    expect(sql.text).toContain('"Load"."customerName"');
    expect(sql.text).toContain('"LoadCompensation"."allocatedGrossCents"');
    expect(sql.text).toContain(')::bigint AS "grossCents"');
    expect(sql.text).toContain('COUNT(*)::bigint');
    // GROUP_CAP+1 is the LIMIT; Prisma.sql binds it as a parameter (it appears in
    // .values, as a $N placeholder in the text) — even the numeric literal we
    // control is parameterized, not string-concatenated.
    expect(sql.text).toContain("LIMIT $");
    expect(sql.values).toContain(GROUP_CAP + 1);
  });

  it("prefers confirmed Load compensation, falls back to legacy Financials, keeps Order invoice state", () => {
    const sql = buildAggregateSql(ORG, ["driver"], {});
    // Money grain: LEFT JOIN both comp and legacy Financials so a load with a
    // Confirmed comp uses canonical cents, and a load with NO comp still counts
    // via its legacy Financials — never dropped, never double-counted (a load is
    // in exactly one grain via the CASE).
    expect(sql.text).toContain('LEFT JOIN "LoadCompensation"');
    expect(sql.text).toContain('"LoadCompensation"."allocationStatus" = \'Confirmed\'');
    expect(sql.text).toContain('LEFT JOIN "Financials"');
    // The CASE prefers the Confirmed comp amount and falls back to the legacy
    // Financials amount, wrapped in SUM (never bare INNER-only comp sum).
    expect(sql.text).toContain('"LoadCompensation"."allocatedGrossCents"');
    expect(sql.text).toContain('"Financials"."grossRate"');
    expect(sql.text).not.toContain('INNER JOIN "LoadCompensation"');
    // OrderFinancials is LEFT JOINed (not INNER) so a confirmed-comp load with no
    // Order money row still aggregates; it only supplies invoice status.
    expect(sql.text).toContain('LEFT JOIN "OrderFinancials"');
    expect(sql.text).not.toContain('INNER JOIN "OrderFinancials"');
    expect(sql.text).toContain('LEFT JOIN "Driver"');
    expect(sql.text).toContain("COALESCE(\"Driver\".\"name\", '(unassigned)')");
  });

  it("throws on zero dims and on >2 dims (belt-and-suspenders past the zod cap)", () => {
    expect(() => buildAggregateSql(ORG, [] as AggDim[], {})).toThrow();
    expect(() => buildAggregateSql(ORG, ["month", "customer", "driver"] as AggDim[], {})).toThrow();
  });

  it("throws (does not compose) if an unknown dim somehow reaches it", () => {
    // zod blocks this at the route, but the builder is defense-in-depth: an
    // unknown key must throw, not silently interpolate the string.
    expect(() => buildAggregateSql(ORG, ["evil" as AggDim], {})).toThrow(/unknown dimension/);
  });

  it("customer needs no coalesce (customerName is NOT NULL) — plain column ref", () => {
    const sql = buildAggregateSql(ORG, ["customer"], {});
    expect(sql.text).toContain('"Load"."customerName" AS "customer"');
    expect(sql.text).not.toContain("COALESCE(\"Load\".\"customerName\"");
  });
});

describe("buildAggregateSql — money grain fallback (prefer Confirmed comp, fall back to legacy Financials)", () => {
  const ORG = "org_grain";
  // Collapse whitespace so the CASE structure is asserted independent of layout.
  const flat = (sql: { text: string }) => sql.text.replace(/\s+/g, " ").trim();

  it("(a) a load WITH a Confirmed comp uses the canonical comp amounts (the CASE's THEN branch)", () => {
    const t = flat(buildAggregateSql(ORG, ["month"], {}));
    // Each money SUM is a CASE that, when the comp is Confirmed, takes the
    // canonical LoadCompensation column.
    expect(t).toContain(
      `SUM( CASE WHEN "LoadCompensation"."allocationStatus" = 'Confirmed' THEN "LoadCompensation"."allocatedGrossCents" ELSE "Financials"."grossRate" END )::bigint AS "grossCents"`
    );
    expect(t).toContain(
      `CASE WHEN "LoadCompensation"."allocationStatus" = 'Confirmed' THEN "LoadCompensation"."driverPayCents" ELSE "Financials"."driverPay" END`
    );
    expect(t).toContain(
      `CASE WHEN "LoadCompensation"."allocationStatus" = 'Confirmed' THEN "LoadCompensation"."netProfitCents" ELSE "Financials"."netProfit" END`
    );
  });

  it("(b) a load with NO Confirmed comp row still counts via legacy Financials (the CASE's ELSE branch over a LEFT JOIN)", () => {
    const t = flat(buildAggregateSql(ORG, ["month"], {}));
    // Legacy Financials is LEFT JOINed (present even without a comp) and is the
    // ELSE branch, so a comp-less load contributes its legacy money instead of
    // being dropped.
    expect(t).toContain(
      `LEFT JOIN "Financials" ON "Financials"."loadId" = "Load"."id" AND "Financials"."orgId" = "Load"."orgId"`
    );
    expect(t).toContain(`ELSE "Financials"."grossRate"`);
  });

  it("(c) no double-count: the money comes from a single CASE branch per load (comp is LEFT-joined only on Confirmed)", () => {
    const t = flat(buildAggregateSql(ORG, ["month"], {}));
    // The comp LEFT JOIN itself filters to Confirmed, so a load's row can match a
    // comp OR not; the CASE then picks exactly one source. Money is never summed
    // from BOTH comp and legacy Financials for the same load.
    expect(t).toContain(
      `LEFT JOIN "LoadCompensation" ON "LoadCompensation"."loadId" = "Load"."id" AND "LoadCompensation"."orgId" = "Load"."orgId" AND "LoadCompensation"."allocationStatus" = 'Confirmed'`
    );
    // Exactly one COUNT(*) — one row per matched Load, never fanned out by a
    // second money join (LoadCompensation.loadId is 1:1 with Load).
    expect((t.match(/COUNT\(\*\)::bigint/g) ?? []).length).toBe(1);
    // Neither money SUM is a bare comp-only sum (which would drop comp-less loads).
    expect(t).not.toContain(`SUM("LoadCompensation"."allocatedGrossCents")::bigint`);
  });
});

describe("coerceCents — bigint-safe money boundary (C-5)", () => {
  it("coerces a bigint within range", () => {
    expect(coerceCents(BigInt(123456))).toBe(123456);
    expect(coerceCents(BigInt(0))).toBe(0);
    expect(coerceCents(-BigInt(500))).toBe(-500); // negatives allowed (a net driver-pay credit)
  });

  it("coerces a plain number and an integer string", () => {
    expect(coerceCents(999)).toBe(999);
    expect(coerceCents("123456")).toBe(123456);
    expect(coerceCents("-42")).toBe(-42);
  });

  it("NULL/undefined → 0 (empty group SUM)", () => {
    expect(coerceCents(null)).toBe(0);
    expect(coerceCents(undefined)).toBe(0);
  });

  it("THROWS MoneyError on a bigint past Number.MAX_SAFE_INTEGER (never truncates)", () => {
    const huge = BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1);
    expect(() => coerceCents(huge)).toThrow(MoneyError);
  });

  it("THROWS on a non-integer numeric string / garbage", () => {
    expect(() => coerceCents("12.5")).toThrow(MoneyError);
    expect(() => coerceCents("abc")).toThrow(MoneyError);
    expect(() => coerceCents(NaN)).toThrow(MoneyError);
  });
});

describe("toAggGroup — raw row → response group", () => {
  const RAW: AggRawRow = {
    month: new Date("2026-01-01T00:00:00.000Z"),
    customer: "Acme Logistics",
    grossCents: BigInt(500000),
    driverPayCents: BigInt(350000),
    netCents: BigInt(150000),
    loadCount: BigInt(7),
  };

  it("emits only the chosen dims, renders month as YYYY-MM-DD, coerces money", () => {
    const g = toAggGroup(RAW, ["month", "customer"]);
    expect(g).toEqual({
      month: "2026-01-01",
      customer: "Acme Logistics",
      grossCents: 500000,
      driverPayCents: 350000,
      netCents: 150000,
      loadCount: 7,
    });
  });

  it("handles month arriving as an ISO string (driver variance)", () => {
    const g = toAggGroup({ ...RAW, month: "2026-03-01" }, ["month"]);
    expect(g.month).toBe("2026-03-01");
    expect(g.customer).toBeUndefined(); // not a chosen dim
  });

  it("propagates a coerceCents overflow as a throw (never a truncated total)", () => {
    const overflow: AggRawRow = { ...RAW, grossCents: BigInt(Number.MAX_SAFE_INTEGER) + BigInt(10) };
    expect(() => toAggGroup(overflow, ["month"])).toThrow(MoneyError);
  });
});
