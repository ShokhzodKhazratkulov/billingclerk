/**
 * Report aggregation (P-C.2 / P3 "revenue by month by customer") — the SQL
 * COMPOSITION layer for the groupBy/sum mode of POST /api/reports/run.
 *
 * WHY RAW SQL: the report builder can group by DATE_TRUNC('month', revenueDate),
 * which Prisma's `groupBy` cannot express in its `by` clause, and it must SUM
 * money over the FULL matched set (no ROW_CAP — capping before summing silently
 * understates a revenue total, forbidden by the plan). So aggregation runs as a
 * single `tx.$queryRaw(Prisma.Sql)` inside withOrg (RLS GUC applies — a bare
 * query under RLS sees 0 rows, C-1). This module builds that Prisma.Sql; the
 * route executes it.
 *
 * INJECTION DEFENSE (the #1 adversarial-review target of this PR):
 *   - The ONLY user-chosen structural input is the groupBy dimension key(s).
 *     Those NEVER reach the SQL text as strings — each key maps through the
 *     server-side `AGG_DIMENSIONS` whitelist to a FIXED, hand-authored
 *     `Prisma.Sql` fragment (SELECT expr + GROUP BY expr). A key not in the
 *     whitelist is impossible to reach here (zod rejects it at the route), and
 *     even if it did, the map lookup returns undefined and buildAggregateSql
 *     throws — the user string is never concatenated.
 *   - Every FILTER VALUE (orgId, date bounds, status/invoiceStatus lists,
 *     driverId) binds as a `${value}` parameter inside a Prisma.sql template, so
 *     it travels in the query's PARAMETER array (`.values`), never its text
 *     (`.text`). The composed Sql's `.text` contains only `$1,$2,…` placeholders
 *     plus our own fixed fragments — asserted by the unit tests.
 *
 * MONEY (C-5): SUM(...) over an Int column returns a Postgres bigint. It crosses
 * to JS as a `bigint` (Prisma) — coerceCents() converts it and throws on a value
 * outside Number.MAX_SAFE_INTEGER rather than silently truncating. COUNT likewise.
 *
 * This module is PURE (no db/network/withOrg import) so the SQL composition is
 * unit-testable by inspecting the returned Prisma.Sql's `.text`/`.values`.
 */
import { Prisma } from "@prisma/client";
import { MoneyError } from "@/lib/money";

/** The whitelisted group-by dimensions. Each maps to a FIXED SQL fragment below;
 *  a user can only ever choose a member of this union (zod-enforced at the route). */
export const AGG_DIMS = ["month", "customer", "driver", "status", "invoiceStatus"] as const;
export type AggDim = (typeof AGG_DIMS)[number];

/**
 * The revenue-date SQL expression: deliveryDate, falling back to createdAt only
 * when deliveryDate is null. This is the app-wide "date money was earned" rule
 * (settlement.ts, analytics/revenue via src/lib/revenue-date.ts) expressed in
 * SQL for the month bucket + the date-range WHERE. Fixed text, no user input.
 */
const REVENUE_DATE_SQL = Prisma.sql`COALESCE("Load"."deliveryDate", "Load"."createdAt")`;

/** One whitelisted dimension: how it appears in SELECT (aliased `dim`) and in the
 *  GROUP BY / ORDER BY. Both are FIXED Prisma.Sql — never built from user text. */
interface DimSpec {
  /** The SELECT expression, aliased to the JSON key the response emits. */
  select: Prisma.Sql;
  /** The bare expression for GROUP BY / ORDER BY (no alias — Postgres groups on
   *  the expression, and referencing the alias isn't portable in GROUP BY). */
  group: Prisma.Sql;
  /** The response key this dimension's value lands under in each group row. */
  key: AggDim;
}

/**
 * THE WHITELIST. A groupBy key resolves to one of these fixed fragments or the
 * request is rejected. customerName is NOT NULL on Load (schema), so no coalesce
 * is needed for `customer`; driver is a LEFT JOIN so an unassigned load coalesces
 * to '(unassigned)'. `month` is the first-of-month UTC of the revenue date, cast
 * to a date so it serializes as 'YYYY-MM-DD' (the client formats "Jan 2026").
 */
export const AGG_DIMENSIONS: Record<AggDim, DimSpec> = {
  month: {
    select: Prisma.sql`DATE_TRUNC('month', ${REVENUE_DATE_SQL})::date AS "month"`,
    group: Prisma.sql`DATE_TRUNC('month', ${REVENUE_DATE_SQL})`,
    key: "month",
  },
  customer: {
    select: Prisma.sql`"Load"."customerName" AS "customer"`,
    group: Prisma.sql`"Load"."customerName"`,
    key: "customer",
  },
  driver: {
    select: Prisma.sql`COALESCE("Driver"."name", '(unassigned)') AS "driver"`,
    group: Prisma.sql`COALESCE("Driver"."name", '(unassigned)')`,
    key: "driver",
  },
  status: {
    select: Prisma.sql`"Load"."status" AS "status"`,
    group: Prisma.sql`"Load"."status"`,
    key: "status",
  },
  invoiceStatus: {
    select: Prisma.sql`"OrderFinancials"."invoiceStatus" AS "invoiceStatus"`,
    group: Prisma.sql`"OrderFinancials"."invoiceStatus"`,
    key: "invoiceStatus",
  },
};

/** The filter shape the SQL WHERE consumes — the same fields buildWhere honors
 *  (mirrors the route's runSchema filters). All values bind as parameters. */
export interface AggFilters {
  createdFrom?: string | null;
  createdTo?: string | null;
  deliveredFrom?: string | null;
  deliveredTo?: string | null;
  status?: string[] | null;
  driverId?: string | null;
  invoiceStatus?: string[] | null;
}

/**
 * Max distinct groups the aggregation may return. NOT a row cap on the sum (the
 * SUM happens in SQL over the full matched set — never capped); this only guards
 * against a pathological grouping (e.g. grouping every distinct customer over
 * all time) returning a table too large to render. We fetch CAP+1 and, if the
 * result exceeds CAP, the route reports it as too-broad (400) rather than
 * returning a partial, misleading total.
 */
export const GROUP_CAP = 1000;

/**
 * Build the parameterized aggregation query for the chosen dimensions + filters.
 *
 * SELECT <dim exprs>, SUM(grossRate)::bigint, SUM(driverPay)::bigint,
 *        SUM(netProfit)::bigint, COUNT(*)::bigint
 * FROM "Load"
 * INNER JOIN "Financials" ON loadId = Load.id   -- money sums need financials;
 *                                                  COUNT is loads-WITH-financials
 * LEFT  JOIN "Driver"     ON Load.driverId = Driver.id
 * WHERE "Load"."orgId" = $orgId AND <filters>
 * GROUP BY <dim exprs>
 * ORDER BY <dim exprs>
 * LIMIT GROUP_CAP + 1
 *
 * `orgId` is bound as a parameter AND the query runs inside withOrg (RLS) — the
 * app-layer orgId predicate is defense-in-depth on top of the GUC, matching the
 * house pattern (with-org.ts).
 *
 * @param orgId  the tenant (bound as a parameter; RLS is the real floor)
 * @param dims   1-2 whitelisted dimension keys (order preserved → column order)
 * @param f      filter values (all bound as parameters)
 */
export function buildAggregateSql(orgId: string, dims: AggDim[], f: AggFilters): Prisma.Sql {
  if (dims.length === 0) throw new Error("buildAggregateSql: at least one dimension required");
  if (dims.length > 2) throw new Error("buildAggregateSql: at most two dimensions");

  const specs = dims.map((d) => {
    const spec = AGG_DIMENSIONS[d];
    // Defense-in-depth: an unknown dim can't reach here (zod enum at the route),
    // but if it somehow did, we refuse rather than composing anything from `d`.
    if (!spec) throw new Error(`buildAggregateSql: unknown dimension ${JSON.stringify(d)}`);
    return spec;
  });

  const selectDims = Prisma.join(specs.map((s) => s.select), ", ");
  const groupDims = Prisma.join(specs.map((s) => s.group), ", ");

  // WHERE fragments — each value binds as a parameter (never inlined). Date
  // bounds use the same UTC day-boundary convention as buildWhere (T00:00:00 /
  // T23:59:59.999) and apply to the underlying columns directly (createdAt /
  // deliveryDate), matching the row-level path's filter semantics exactly.
  const conds: Prisma.Sql[] = [
    Prisma.sql`"Load"."orgId" = ${orgId}`,
    // Summary money is one row per DIRECT Load. A Trip's one confirmed pay
    // cannot be pushed down across child Loads without inventing an allocation,
    // so active Trip members leave this population entirely. Phase-12 Trip
    // performance is reported at Trip grain instead.
    Prisma.sql`NOT EXISTS (
      SELECT 1 FROM "TripLoad"
      WHERE "TripLoad"."orgId" = "Load"."orgId"
        AND "TripLoad"."loadId" = "Load"."id"
        AND "TripLoad"."removedAt" IS NULL
    )`,
  ];

  if (f.createdFrom) conds.push(Prisma.sql`"Load"."createdAt" >= ${new Date(`${f.createdFrom}T00:00:00.000Z`)}`);
  if (f.createdTo) conds.push(Prisma.sql`"Load"."createdAt" <= ${new Date(`${f.createdTo}T23:59:59.999Z`)}`);
  if (f.deliveredFrom) conds.push(Prisma.sql`"Load"."deliveryDate" >= ${new Date(`${f.deliveredFrom}T00:00:00.000Z`)}`);
  if (f.deliveredTo) conds.push(Prisma.sql`"Load"."deliveryDate" <= ${new Date(`${f.deliveredTo}T23:59:59.999Z`)}`);

  // status / invoiceStatus IN (...) — each element binds individually via
  // Prisma.join, so a value like `x'); DROP TABLE` is a harmless bound string.
  if (f.status && f.status.length) {
    conds.push(Prisma.sql`"Load"."status" IN (${Prisma.join(f.status)})`);
  }
  if (f.invoiceStatus && f.invoiceStatus.length) {
    conds.push(Prisma.sql`"OrderFinancials"."invoiceStatus" IN (${Prisma.join(f.invoiceStatus)})`);
  }
  if (f.driverId) conds.push(Prisma.sql`"Load"."driverId" = ${f.driverId}`);

  const where = Prisma.join(conds, " AND ");

  // Money grain: prefer the Confirmed per-Load LoadCompensation (canonical after
  // P6 — never repeats one Order gross across split Loads); fall back to the
  // legacy per-Load Financials for any Load that has not yet been mirrored (no
  // Confirmed comp row). This COALESCE-per-column fallback mirrors report-run.ts
  // / settlement.ts: a Load counts under exactly ONE grain, so nothing is
  // double-counted and no Load carrying money is dropped. Both money joins are
  // LEFT JOINs; a Load with NEITHER grain contributes 0 money to its group but
  // still counts (COUNT reflects the matched loads, not loads-with-money).
  //
  // OrderFinancials is LEFT JOINed (not INNER) so a Load with a Confirmed comp
  // but a NULL/absent orderId still aggregates its money; it only supplies the
  // one commercial invoice status without repeating Order gross. LEFT JOIN
  // Driver retains unassigned Loads in the operational totals.
  const confirmedComp = Prisma.sql`
    "LoadCompensation"."allocationStatus" = 'Confirmed'`;
  return Prisma.sql`
    SELECT ${selectDims},
      SUM(
        CASE WHEN ${confirmedComp}
          THEN "LoadCompensation"."allocatedGrossCents"
          ELSE "Financials"."grossRate"
        END
      )::bigint AS "grossCents",
      SUM(
        CASE WHEN ${confirmedComp}
          THEN "LoadCompensation"."driverPayCents"
          ELSE "Financials"."driverPay"
        END
      )::bigint AS "driverPayCents",
      SUM(
        CASE WHEN ${confirmedComp}
          THEN "LoadCompensation"."netProfitCents"
          ELSE "Financials"."netProfit"
        END
      )::bigint AS "netCents",
      COUNT(*)::bigint AS "loadCount"
    FROM "Load"
    LEFT JOIN "LoadCompensation"
      ON "LoadCompensation"."loadId" = "Load"."id"
      AND "LoadCompensation"."orgId" = "Load"."orgId"
      AND "LoadCompensation"."allocationStatus" = 'Confirmed'
    LEFT JOIN "Financials"
      ON "Financials"."loadId" = "Load"."id"
      AND "Financials"."orgId" = "Load"."orgId"
    LEFT JOIN "OrderFinancials"
      ON "OrderFinancials"."orderId" = "Load"."orderId"
      AND "OrderFinancials"."orgId" = "Load"."orgId"
    LEFT JOIN "Driver" ON "Load"."driverId" = "Driver"."id"
    WHERE ${where}
    GROUP BY ${groupDims}
    ORDER BY ${groupDims}
    LIMIT ${GROUP_CAP + 1}
  `;
}

/**
 * Coerce a Postgres SUM/COUNT result (a bigint, or occasionally a number/string
 * depending on the driver) to a safe integer number of cents. Throws (MoneyError,
 * the same class the rest of the money boundary throws) on a non-finite value or
 * one outside Number.MAX_SAFE_INTEGER — NEVER silently truncates a money total
 * (C-5). NULL (an empty group's SUM) coerces to 0 — but a grouped SUM over an
 * INNER JOIN never yields NULL in practice; this is belt-and-suspenders.
 */
export function coerceCents(v: bigint | number | string | null | undefined): number {
  if (v === null || v === undefined) return 0;
  let n: number;
  if (typeof v === "bigint") {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new MoneyError(`coerceCents: aggregate exceeds safe-integer range: ${v.toString()}`);
    }
    n = Number(v);
  } else if (typeof v === "number") {
    n = v;
  } else {
    // A numeric string (some drivers stringify bigint). Must be an integer string.
    if (!/^-?\d+$/.test(v.trim())) {
      throw new MoneyError(`coerceCents: non-integer aggregate string: ${JSON.stringify(v)}`);
    }
    n = Number(v);
  }
  if (!Number.isFinite(n) || !Number.isSafeInteger(n)) {
    throw new MoneyError(`coerceCents: aggregate not a safe integer: ${JSON.stringify(v)}`);
  }
  return n;
}

/** One aggregated group in the response. Dimension values land under their dim
 *  key; money is raw integer cents (client formats). `month` is a 'YYYY-MM-DD'
 *  (first-of-month) string; other dims are their string value. */
export interface AggGroup {
  month?: string;
  customer?: string;
  driver?: string;
  status?: string;
  invoiceStatus?: string;
  grossCents: number;
  driverPayCents: number;
  netCents: number;
  loadCount: number;
}

/** The raw row shape $queryRaw returns for the aggregation query (before coercion).
 *  Dimension columns are present per the chosen dims; money/count are bigint. */
export interface AggRawRow {
  month?: Date | string | null;
  customer?: string | null;
  driver?: string | null;
  status?: string | null;
  invoiceStatus?: string | null;
  grossCents: bigint | number | string | null;
  driverPayCents: bigint | number | string | null;
  netCents: bigint | number | string | null;
  loadCount: bigint | number | string | null;
}

/**
 * Map a raw aggregation row → the response AggGroup: pull each chosen dimension's
 * value under its key (month rendered as a 'YYYY-MM-DD' string), coerce every
 * money/count field through coerceCents (throws on overflow). Only the chosen
 * dims are emitted (the raw row won't carry the others).
 */
export function toAggGroup(row: AggRawRow, dims: AggDim[]): AggGroup {
  const g: AggGroup = {
    grossCents: coerceCents(row.grossCents),
    driverPayCents: coerceCents(row.driverPayCents),
    netCents: coerceCents(row.netCents),
    loadCount: coerceCents(row.loadCount),
  };
  for (const d of dims) {
    if (d === "month") {
      // DATE_TRUNC(...)::date arrives as a Date (pg parses `date` → JS Date at
      // UTC midnight) or an ISO string; normalize to 'YYYY-MM-DD'.
      const m = row.month;
      g.month = m instanceof Date ? m.toISOString().slice(0, 10) : (m ?? undefined) as string | undefined;
    } else {
      g[d] = (row[d] ?? undefined) as string | undefined;
    }
  }
  return g;
}
