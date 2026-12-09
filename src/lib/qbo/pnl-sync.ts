/**
 * QBO ProfitAndLoss expense read-back (P2-5, Phase B — financial-architecture-audit
 * §4-1). The read-side counterpart to bill-sync/invoice-sync: those PUSH money the
 * TMS knows (invoices, driver-pay Bills) up to QBO; this PULLS QBO's operating
 * expenses DOWN into a read-only per-period cache so TMS dashboards can show true
 * net P&L — revenue + driver pay from the TMS, operating expenses from QBO —
 * WITHOUT ever rebuilding expense capture in-app (owner decision: QBO owns
 * operating expenses via its native bank feeds/vendor bills; no expense-capture UI
 * in the TMS, ever).
 *
 * Direction of money (mirror of the push modules' boundary discipline):
 *   - QBO's ProfitAndLoss report speaks DOLLARS, as decimal STRINGS ("1,234.56").
 *   - BillingClerk stores money as integer CENTS (money.ts).
 * Every amount crosses the units line exactly once, at parsePnlExpenses, via
 * toCents() — which applies the one rounding policy and returns 0 for absent/empty
 * cells. A PRESENT non-empty non-numeric cell is corrupt data and throws (C-5).
 *
 * DORMANT-BY-DESIGN: every entry point that touches QBO guards isQboConfigured()
 * and no-ops when false — this ships before the org has a QBO subscription.
 *
 * Network I/O NEVER runs inside a withOrg interactive tx (the house rule restated
 * at invoice-sync.ts:21-24 and bill-sync.ts): a withOrg tx would pin a pooled
 * connection across the Intuit round-trip. So the qboFetch() happens BETWEEN txns,
 * and the cache replace (delete + insert) is ONE short withOrg tx AFTER the fetch.
 *
 * DOUBLE-COUNT TRAP: once P2-1 Bills flow, QBO's expense section CONTAINS the
 * "Driver Pay" account this app itself pushes. The cache is a FAITHFUL mirror, so
 * we store ALL expense rows (including Driver Pay); the double-count is avoided at
 * READ time — getExpenseSummary EXCLUDES DRIVER_PAY_ACCOUNT_NAME (imported from
 * bill-sync, single source of truth) so true-net-P&L consumers never count driver
 * pay twice (the TMS is the authority for driver pay).
 */
import { toCents, MoneyError } from "@/lib/money";
import { qboFetch, isQboConfigured } from "@/lib/qbo/client";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import {
  firstDayOfMonthUTC,
  lastDayOfMonthUTC,
  previousMonthUTC,
  toDayStringUTC,
} from "@/lib/date-utils";
import { DRIVER_PAY_ACCOUNT_NAME } from "@/lib/qbo/bill-sync";

/** One parsed QBO P&L expense cell: an (account × Class) amount for the period. */
export interface ParsedExpenseLine {
  accountName: string;
  className: string | null;
  amountCents: number;
}

// --- Minimal structural shapes of Intuit's ProfitAndLoss report JSON. --------
// The report is { Header, Columns: { Column: [...] }, Rows: { Row: [...] } }. A
// Row is either a Section (type "Section", carries `group`, a `Header`, nested
// `Rows`, and a `Summary`) or a leaf Data row (type "Data", carries `ColData`).
// Everything is optional/unknown because a defensive parser must tolerate a realm
// with zero expenses (no Expenses section at all) by returning [] — see below.
interface ColData {
  value?: unknown;
  id?: unknown;
}
interface ReportColumn {
  ColTitle?: unknown;
  ColType?: unknown;
}
interface ReportRow {
  type?: unknown;
  group?: unknown;
  Header?: { ColData?: ColData[] };
  Rows?: { Row?: ReportRow[] };
  Summary?: { ColData?: ColData[] };
  ColData?: ColData[];
}
interface PnlReport {
  Columns?: { Column?: ReportColumn[]; Col?: ReportColumn[] };
  Rows?: { Row?: ReportRow[] };
}

/** A cell whose string value is empty/whitespace means $0 / absent, NOT garbage. */
function isEmptyCell(value: unknown): boolean {
  return value == null || (typeof value === "string" && value.trim() === "");
}

/**
 * The column definitions, tolerating Intuit's two spellings (`Columns.Column` in
 * the live API, `Columns.Col` in some docs/SDKs). Returns [] when absent.
 */
function reportColumns(report: PnlReport): ReportColumn[] {
  const cols = report?.Columns;
  if (!cols) return [];
  return cols.Column ?? cols.Col ?? [];
}

/**
 * Map each column INDEX to a className, for a report requested with
 * summarize_column_by=Classes. The FIRST column is the account label (index 0 →
 * not a class). Every subsequent column is a Class, EXCEPT a trailing "Total"
 * column (Intuit appends a grand-total column). A column with an empty title is
 * the "unclassified"/"Not Specified" column → className null (matches the schema's
 * "null = unclassified column" contract).
 *
 * Returns a map from column index (>=1) to className|null. When there are no class
 * columns (a plain, non-summarized report — only the account label + one Total),
 * this yields a single index-1 entry mapping to null so each account row still
 * produces exactly one cell.
 */
function classColumnMap(columns: ReportColumn[]): Map<number, string | null> {
  const map = new Map<number, string | null>();
  for (let i = 1; i < columns.length; i++) {
    const title = typeof columns[i].ColTitle === "string" ? (columns[i].ColTitle as string).trim() : "";
    // A trailing "Total" column is the grand total — never a Class. Skip it.
    if (title.toLowerCase() === "total") continue;
    map.set(i, title === "" ? null : title);
  }
  // Plain report (no class columns survived — e.g. only [account, "Total"]): emit a
  // single unclassified cell at index 1 so every account row yields one row.
  if (map.size === 0 && columns.length >= 2) map.set(1, null);
  return map;
}

/** Is this the Expenses section? Intuit is inconsistent — the section may carry a
 *  `group: "Expenses"`, OR only a Header/ColData[0].value of "Expenses". Check both. */
function isExpensesSection(row: ReportRow): boolean {
  if (typeof row.group === "string" && row.group === "Expenses") return true;
  const label = row.Header?.ColData?.[0]?.value;
  return typeof label === "string" && label.trim() === "Expenses";
}

/** Find the top-level Expenses section anywhere in the report's Row list. */
function findExpensesSection(rows: ReportRow[]): ReportRow | null {
  for (const row of rows) {
    if (isExpensesSection(row)) return row;
  }
  return null;
}

/**
 * Walk a section's nested rows, emitting one ParsedExpenseLine per (account × class)
 * cell. Sections nest (QBO groups sub-accounts under a parent), so recurse into any
 * child that has its own `Rows.Row`. A leaf Data row's ColData[0].value is the
 * account name; ColData[i].value for each class column i is that account's amount
 * in that class. The section's own `Summary` ("Total Expenses"/"Total <parent>") is
 * NOT a ColData-bearing leaf here — we only read leaf rows' ColData — so summary
 * rows are skipped structurally (they live on row.Summary, never row.ColData).
 */
function walkSection(
  section: ReportRow,
  classCols: Map<number, string | null>,
  out: ParsedExpenseLine[]
): void {
  const childRows = section.Rows?.Row ?? [];
  for (const row of childRows) {
    // A nested sub-section (parent account with children): recurse. Its own Summary
    // total is ignored (we never read row.Summary), so no double counting.
    if (row.Rows?.Row && row.Rows.Row.length > 0) {
      walkSection(row, classCols, out);
      continue;
    }
    // A leaf Data row: ColData[0] = account name, ColData[i] = amount per class.
    const colData = row.ColData;
    if (!colData || colData.length === 0) continue;
    const accountName = colData[0]?.value;
    if (typeof accountName !== "string" || accountName.trim() === "") continue;

    for (const [colIndex, className] of classCols) {
      const cell = colData[colIndex]?.value;
      // Empty/absent cell → $0 for this account×class; skip storing a zero row so
      // the mirror only holds cells that actually carry an amount. A PRESENT
      // non-empty cell is converted (and VALIDATED — a non-numeric present cell
      // throws MoneyError rather than coercing to $0) in amountCentsFromCell.
      if (isEmptyCell(cell)) continue;
      out.push({
        accountName: accountName.trim(),
        className,
        amountCents: amountCentsFromCell(cell),
      });
    }
  }
}

/**
 * Convert one QBO P&L money cell (a dollar decimal STRING like "1,234.56" or
 * "-50.00") to integer cents. The cell is already known non-empty (walkSection
 * skips empties). toCents handles the "$1,234.56" → 123456 conversion and its
 * rounding policy. BUT toCents SILENTLY returns 0 for un-parseable input, which
 * would hide corrupt QBO data as a $0 expense (C-5) — so we first assert the value
 * is a numeric string (or a number); a present non-numeric cell throws MoneyError
 * via toCentsStrict-style validation, mirroring the money-boundary standard.
 */
function amountCentsFromCell(cell: unknown): number {
  // A JSON number is fine (some SDKs coerce). A string must be a full numeric
  // amount end-to-end; a partial/garbage string is corrupt data, not $0.
  if (typeof cell === "number") return toCents(cell);
  if (typeof cell === "string") {
    const stripped = cell.replace(/[$,\s]/g, "");
    // Signed decimal: QBO expense cells may be negative (credits/refunds).
    if (!/^-?(\d+(\.\d+)?|\.\d+)$/.test(stripped)) {
      // Reuse the money module's error class so callers catch the same type they
      // catch everywhere else money is parsed (C-5: never coerce garbage to $0).
      throw new MoneyError(`parsePnlExpenses: non-numeric expense cell: ${JSON.stringify(cell)}`);
    }
    return toCents(stripped);
  }
  // Non-string, non-number, non-empty (e.g. an object) — corrupt.
  throw new MoneyError(`parsePnlExpenses: unreadable expense cell: ${JSON.stringify(cell)}`);
}

/**
 * PURE. Parse Intuit's ProfitAndLoss report JSON into the flat set of expense
 * cells to mirror. Exported for unit testing against a realistic fixture.
 *
 * Defensive contract: unknown/missing structure returns [] rather than throwing —
 * a realm with zero expenses simply has no Expenses section (return []). The ONE
 * thing that DOES throw is a PRESENT expense cell whose value is non-empty but
 * non-numeric: that is corrupt money data, and swallowing it as $0 is exactly the
 * C-5 money-coercion defect (never `|| 0`).
 *
 * Handles both the class-summarized report (summarize_column_by=Classes → multiple
 * Class columns per row, last usually "Total" which is skipped) and the plain
 * report (one amount column → className null on every row). The section's own
 * "Total Expenses" summary row is skipped structurally (it lives on row.Summary,
 * which this parser never reads).
 */
export function parsePnlExpenses(report: unknown): ParsedExpenseLine[] {
  const r = (report ?? {}) as PnlReport;
  const topRows = r?.Rows?.Row;
  if (!Array.isArray(topRows)) return [];

  const section = findExpensesSection(topRows);
  if (!section) return []; // no expenses on this realm/period

  const classCols = classColumnMap(reportColumns(r));
  if (classCols.size === 0) return []; // no amount columns at all → nothing to read

  const out: ParsedExpenseLine[] = [];
  walkSection(section, classCols, out);
  return out;
}

/**
 * Pull QBO's ProfitAndLoss expenses for ONE period and REPLACE the org's cached
 * rows for that exact period. Dormant-gated. Network fetch happens OUTSIDE any tx;
 * the cache replace (deleteMany + createMany) is ONE short withOrg tx.
 *
 * REPLACE-ON-REFRESH (schema note): deleteMany({orgId, period}) then createMany the
 * freshly-parsed rows. NO upsert-by-unique — className is nullable and PG treats
 * NULLs as DISTINCT in unique indexes (the C-1 partial-unique lesson); delete+insert
 * sidesteps the trap entirely and keeps the mirror an exact snapshot of the report.
 *
 * Errors: captured to Sentry (scope "qbo.pullExpenses") and RETHROWN — the caller
 * (syncQboExpenses) decides how to handle a failed period (it try/catches per
 * period so one bad month never kills the other). Returns { rows } on success.
 */
export async function pullExpensesForPeriod(
  orgId: string,
  periodStart: Date,
  periodEnd: Date
): Promise<{ rows: number }> {
  if (!isQboConfigured()) return { rows: 0 }; // dormant

  try {
    const startStr = toDayStringUTC(periodStart);
    const endStr = toDayStringUTC(periodEnd);
    // Accrual + by-Class summarization (Plus tier). A non-Plus realm simply returns
    // no class columns → every row parses with className null (still correct).
    const path =
      `/reports/ProfitAndLoss?start_date=${startStr}&end_date=${endStr}` +
      `&accounting_method=Accrual&summarize_column_by=Classes`;
    const report = await qboFetch<unknown>(orgId, path);

    const parsed = parsePnlExpenses(report);

    // ONE short tx: replace this org's rows for this exact period.
    await withOrg(orgId, async (tx) => {
      // Stack-review F-A: serialize concurrent replaces of the SAME org+period.
      // Under READ COMMITTED, two overlapping pulls (scheduled cron tick racing an
      // operator's manual curl) interleave as delete/insert/insert — B's predicate
      // DELETE never sees A's not-yet-committed inserts, so both insert and the
      // period double-counts until the next clean run. A partial-unique can't fix
      // it (className is nullable — the C-1 NULL-distinctness trap), so take a pg
      // advisory xact lock keyed on org+period: the second tx blocks here until
      // the first commits, then its delete sees and clears the first's rows.
      // Auto-released at commit/rollback (xact-scoped). Same primitive family as
      // the settlement finalize row lock (settlements route, audit #14).
      // $executeRaw, not $queryRaw: the lock function returns SQL void, which
      // the driver-adapter stack cannot deserialize (see src/lib/advisory-lock.ts).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`qbo_expense:${orgId}:${startStr}:${endStr}`}))`;
      await tx.qboExpenseLine.deleteMany({ where: { orgId, periodStart, periodEnd } });
      if (parsed.length > 0) {
        await tx.qboExpenseLine.createMany({
          data: parsed.map((p) => ({
            orgId,
            periodStart,
            periodEnd,
            accountName: p.accountName,
            className: p.className,
            amountCents: p.amountCents,
          })),
        });
      }
    });

    return { rows: parsed.length };
  } catch (e) {
    captureError(e, { scope: "qbo.pullExpenses", extra: { orgId, periodStart, periodEnd } });
    throw e; // caller decides (syncQboExpenses per-period try/catch)
  }
}

/** Per-run outcome for the cron: how many periods succeeded vs failed. */
export interface QboExpenseSyncResult {
  pulled: number;
  failed: number;
}

/**
 * Sync QBO expenses for the CURRENT and PREVIOUS month (UTC month boundaries).
 * Current + prior month cover late-arriving bank-feed transactions — a bank feed
 * import posts an expense into last month days into this one, so re-pulling the
 * prior month keeps the mirror correct as those settle.
 *
 * Per-period try/catch: one failed month must NOT kill the other. NEVER throws to
 * the cron — returns { pulled, failed } counts so the cron's per-org loop keeps
 * going for other orgs (mirrors syncPaymentsFromQbo's never-throw contract).
 */
export async function syncQboExpenses(orgId: string, now: Date): Promise<QboExpenseSyncResult> {
  const currentStart = firstDayOfMonthUTC(now);
  const currentEnd = lastDayOfMonthUTC(now);
  const prev = previousMonthUTC(now);
  const prevStart = firstDayOfMonthUTC(prev);
  const prevEnd = lastDayOfMonthUTC(prev);

  let pulled = 0;
  let failed = 0;
  for (const [start, end] of [
    [currentStart, currentEnd],
    [prevStart, prevEnd],
  ] as const) {
    try {
      await pullExpensesForPeriod(orgId, start, end);
      pulled++;
    } catch {
      // Already captured to Sentry inside pullExpensesForPeriod; count and move on.
      failed++;
    }
  }
  return { pulled, failed };
}

/** One aggregated account (or class) total, in integer cents. */
export interface ExpenseAccountTotal {
  accountName: string;
  amountCents: number;
}
export interface ExpenseClassTotal {
  className: string | null;
  amountCents: number;
}

/**
 * The true-net-P&L expense summary a dashboard reads: the cached expense rows over
 * every period intersecting [from, to], aggregated by account and by class, with a
 * grand total — all EXCLUDING the Driver Pay account so driver pay (which the TMS
 * is the authority for, and which bill-sync pushes up into QBO's expense section)
 * is never double-counted. The excluded amount is reported separately in
 * driverPayExcludedCents for transparency (an accountant can see what was removed).
 *
 * Aggregated in JS: the row count is tiny (dozens of cells per month), and it keeps
 * the sum in one place with the exclusion applied consistently to every output.
 *
 * Period intersection: a cached row's [periodStart, periodEnd] OVERLAPS [from, to]
 * when periodStart <= to AND periodEnd >= from (standard interval overlap). This is
 * a coarse month-granularity filter — a caller asking for a partial month gets that
 * whole month's expenses (the cache has no finer granularity), which is the correct
 * behavior for a monthly P&L mirror.
 */
export async function getExpenseSummary(
  orgId: string,
  from: Date,
  to: Date
): Promise<{
  byAccount: ExpenseAccountTotal[];
  byClass: ExpenseClassTotal[];
  totalCents: number;
  driverPayExcludedCents: number;
  freshestFetchAt: Date | null;
}> {
  const rows = await withOrg(orgId, (tx) =>
    tx.qboExpenseLine.findMany({
      where: {
        orgId,
        periodStart: { lte: to },
        periodEnd: { gte: from },
      },
      select: { accountName: true, className: true, amountCents: true, fetchedAt: true },
    })
  );

  const byAccount = new Map<string, number>();
  const byClass = new Map<string | null, number>();
  let totalCents = 0;
  let driverPayExcludedCents = 0;
  let freshestFetchAt: Date | null = null;

  for (const row of rows) {
    // Track freshness across ALL rows (even excluded ones — it reflects when the
    // mirror was last refreshed, independent of the exclusion).
    if (!freshestFetchAt || row.fetchedAt > freshestFetchAt) freshestFetchAt = row.fetchedAt;

    // Double-count guard: the Driver Pay account is TMS-authoritative — exclude it
    // from every aggregate, but report the excluded sum for transparency.
    if (row.accountName === DRIVER_PAY_ACCOUNT_NAME) {
      driverPayExcludedCents += row.amountCents;
      continue;
    }

    byAccount.set(row.accountName, (byAccount.get(row.accountName) ?? 0) + row.amountCents);
    byClass.set(row.className, (byClass.get(row.className) ?? 0) + row.amountCents);
    totalCents += row.amountCents;
  }

  return {
    byAccount: [...byAccount.entries()].map(([accountName, amountCents]) => ({ accountName, amountCents })),
    byClass: [...byClass.entries()].map(([className, amountCents]) => ({ className, amountCents })),
    totalCents,
    driverPayExcludedCents,
    freshestFetchAt,
  };
}

/** The org-wide span the expense cache covers: the earliest periodStart and the
 *  latest periodEnd over ALL cached rows. Both null when the cache is empty. */
export interface ExpenseCacheCoverage {
  oldestPeriodStart: Date | null;
  newestPeriodEnd: Date | null;
}

/**
 * Org-wide cache coverage (P-C.2): the min periodStart and max periodEnd across
 * every cached QboExpenseLine for the org, regardless of the requested range.
 *
 * WHY: a range query returning [] is ambiguous — "this range has genuinely zero
 * expenses" vs "this range was never synced" look identical (the C-2 display
 * ambiguity the map flagged). Coverage lets the UI tell them apart: a selected
 * range OUTSIDE [oldest, newest] is "not synced for this range"; inside it and
 * empty is a real zero. One cheap aggregate, inside the SAME withOrg tenant scope
 * as getExpenseSummary (RLS applies — C-1).
 */
export async function getExpenseCacheCoverage(orgId: string): Promise<ExpenseCacheCoverage> {
  const agg = await withOrg(orgId, (tx) =>
    tx.qboExpenseLine.aggregate({
      where: { orgId },
      _min: { periodStart: true },
      _max: { periodEnd: true },
    })
  );
  return {
    oldestPeriodStart: agg._min.periodStart ?? null,
    newestPeriodEnd: agg._max.periodEnd ?? null,
  };
}

/**
 * How many DISTINCT cached months intersect [from, to] (adversarial-review FIX B).
 * The cache stores whole-month periods (syncQboExpenses writes
 * firstDayOfMonthUTC..lastDayOfMonthUTC), so distinct periodStart values over the
 * standard interval-overlap filter = the number of months in the window that have
 * ANY synced data. The P&L route compares this against monthSpanUTC(from, to) to
 * grade expense coverage full/partial/none — so a true-net figure over a window
 * with unsynced months is flagged instead of silently reading as "zero expenses".
 * Same withOrg tenant scope as the other readers (RLS — C-1).
 */
export async function countExpenseMonthsCovered(
  orgId: string,
  from: Date,
  to: Date
): Promise<number> {
  const rows = await withOrg(orgId, (tx) =>
    tx.qboExpenseLine.findMany({
      where: {
        orgId,
        periodStart: { lte: to },
        periodEnd: { gte: from },
      },
      distinct: ["periodStart"],
      select: { periodStart: true },
    })
  );
  return rows.length;
}
