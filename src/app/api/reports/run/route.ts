/**
 * Run a custom report (P-D.1). Takes a field set + filters + sort, runs ONE
 * governed query over the org's loads (joined to financials/driver/customer),
 * and returns the flat rows the field-registry accessors read. The client
 * projects the chosen columns + offers CSV; the server returns full joined rows
 * so the same response powers both the on-screen preview and the export.
 *
 * POST /api/reports/run  { fields[], filters, sort }
 *
 * Role-gated to Trip/report readers (admin/dispatcher/accountant; owner bypasses). Load +
 * Financials are RLS-governed, so the read runs inside withOrg(orgId) — the tx
 * sets app.current_org, no cross-tenant row can return.
 *
 * Money stays integer CENTS on the wire; the client formats at the edge.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400, LOAD_STATUSES, INVOICE_STATUSES } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { resolveFields } from "@/lib/report-fields";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { captureError } from "@/lib/observe";
import { MoneyError } from "@/lib/money";
import { runRowReport, REPORT_ROW_CAP } from "@/lib/report-run";
import {
  AGG_DIMS,
  buildAggregateSql,
  toAggGroup,
  GROUP_CAP,
  type AggDim,
  type AggRawRow,
} from "@/lib/report-aggregate";
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish();
const entityId = z.string().trim().min(1).max(191);
const runSchema = z.object({
  fields: z.array(z.string()).min(1, "Pick at least one field"),
  filters: z
    .object({
      createdFrom: isoDate, createdTo: isoDate,
      deliveredFrom: isoDate, deliveredTo: isoDate,
      // Enum-array (not bare string[]) — same canonical sets as the DB CHECK, so a
      // junk filter is a clean 400 rather than a silently-empty result set.
      status: z.array(z.enum(LOAD_STATUSES)).nullish(),
      driverId: z.string().nullish(),
      invoiceStatus: z.array(z.enum(INVOICE_STATUSES)).nullish(),
      tripId: entityId.nullish(),
    })
    .default({}),
  sort: z.object({ key: z.string(), desc: z.boolean() }).nullish(),
  // Summary mode (P-C.2): 1-2 whitelisted dimensions → aggregate instead of rows.
  // z.enum over AGG_DIMS is the FIRST injection guard — an unknown dim is a clean
  // 400, never reaching the SQL builder. Deduped + capped at 2 by the transform;
  // absent/empty → the row-level path (byte-identical to before this PR).
  groupBy: z
    .array(z.enum(AGG_DIMS))
    .max(2, "At most two group-by dimensions")
    .transform((arr) => [...new Set(arr)]) // dedupe, preserve first-seen order
    .nullish(),
});

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
} as const;

function reportJson(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, {
    ...init,
    headers: NO_STORE_HEADERS,
  });
}

/**
 * Summary-mode handler: run the parameterized aggregation query and coerce the
 * bigint SUMs to safe-integer cents. The SQL is built by report-aggregate.ts —
 * user input reaches it ONLY as (a) whitelisted dimension keys → fixed Sql
 * fragments, and (b) filter values → bound parameters. Runs inside withOrg so
 * the RLS GUC applies (a bare aggregate under RLS sees 0 rows — C-1).
 *
 * NO row cap: SUM is computed in SQL over the full matched set. The only ceiling
 * is GROUP_CAP on the number of distinct groups (report-aggregate fetches CAP+1);
 * exceeding it → 400 "narrow your range" rather than a partial, misleading total.
 */
async function runAggregate(orgId: string, dims: AggDim[], filters: z.infer<typeof runSchema>["filters"]) {
  const sql = buildAggregateSql(orgId, dims, {
    createdFrom: filters.createdFrom, createdTo: filters.createdTo,
    deliveredFrom: filters.deliveredFrom, deliveredTo: filters.deliveredTo,
    status: filters.status, invoiceStatus: filters.invoiceStatus, driverId: filters.driverId,
  });

  const raw = await withOrg(orgId, (tx) => tx.$queryRaw<AggRawRow[]>(sql));

  // GROUP_CAP+1 was requested; if we got more than CAP distinct groups the
  // grouping is too broad to render as a table — refuse rather than truncate the
  // total (truncating would silently understate the summed revenue).
  if (raw.length > GROUP_CAP) {
    return reportJson(
      { error: `Too many groups (${GROUP_CAP}+). Narrow your date range or filters.` },
      { status: 400 }
    );
  }

  try {
    const groups = raw.map((r) => toAggGroup(r, dims));
    return reportJson({
      groups,
      dims,
      truncatedGroups: false,
      scope: "directLoadsOnly" as const,
    });
  } catch (e) {
    // A money aggregate outside safe-integer range (coerceCents throws MoneyError)
    // is corrupt/overflowed data — surface a clean 400, never a truncated total.
    if (e instanceof MoneyError) {
      return reportJson({ error: "Aggregate total is out of range." }, { status: 400 });
    }
    throw e;
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;

  // Moderate limit — each run is a bounded (5k-row) but real DB scan.
  const rl = await checkRateLimit("reportRun", org.orgId);
  if (!rl.ok) return rateLimitedResponse(rl);

  const body = await request.json().catch(() => null);
  const parsed = parseOr400(runSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  // ── Summary mode (P-C.2): aggregate over groupBy dimensions, SUM in SQL ──
  // When groupBy is present, run the parameterized aggregation query instead of
  // the row-level scan. `fields` is still validated (the schema requires >=1) but
  // ignored for the projection here — the aggregation shape is fixed. The dims
  // are already the AggDim enum (zod-whitelisted) and deduped/capped at 2.
  if (parsed.groupBy && parsed.groupBy.length > 0) {
    // Aggregate reports intentionally exclude active Trip members because Trip
    // pay exists once at Trip grain. Never accept tripId and then silently
    // return the direct-load-only population (or a plausible empty result).
    if (parsed.filters.tripId) {
      return reportJson(
        { error: "Trip reports are row-level. Choose a Trip report preset instead of summary mode." },
        { status: 400 }
      );
    }
    return runAggregate(org.orgId, parsed.groupBy as AggDim[], parsed.filters);
  }

  // Enforce the SAME registry contract the client uses: drop unknown field keys
  // and reject an all-garbage set before touching the DB (don't run an expensive
  // scan for fields the client can't map).
  if (resolveFields(parsed.fields).length === 0) {
    return reportJson({ error: "No valid report fields requested." }, { status: 400 });
  }

  // Extracted runner (report-run.ts) — shared with the report EMAIL route so
  // preview and delivery can never run different queries.
  //
  // A money invariant that fails inside ONE row (a TripCompensation that does
  // not reconcile, corrupt COD cents) used to escape as an uncaught MoneyError
  // and 500 the whole report surface — one bad Load hid every good one. The
  // runner degrades that row's money to explicit nulls and returns the reason;
  // truly unexpected failures are still captured and answered 500.
  try {
    const { rows, truncated, notices } = await runRowReport(org.orgId, parsed.filters);
    return reportJson({ rows, count: rows.length, truncated, cap: REPORT_ROW_CAP, notices });
  } catch (error) {
    if (error instanceof MoneyError) {
      // Survived per-row degradation → the whole report's money is unusable.
      return reportJson({ error: "Report money failed validation." }, { status: 400 });
    }
    captureError(error, { scope: "api.reports.run", extra: { orgId: org.orgId } });
    return reportJson({ error: "Failed to run the report." }, { status: 500 });
  }
}
