/**
 * POST /api/reports/email (P5 #31) — email the CURRENT report as a CSV
 * attachment, after the human reviewed the exact To/Subject/Body/attachment in
 * the ReportEmailDialog (review-before-send law: NOTHING sends unseen).
 *
 * The server re-runs the report itself through the SAME runner the preview
 * used (report-run.ts / report-aggregate.ts) — the client sends the report
 * CONFIG, never CSV bytes, so a tampered payload can't put words in the org's
 * mouth. Subject/body come from buildReportEmailContent, the same pure builder
 * the dialog rendered (byte-identical preview). Idempotency: user-scoped
 * requestId claim in report-email.ts.
 *
 * Role-gated like every reports surface (admin/accountant; owner bypasses) and
 * rate-limited in the shared reportRun bucket — an email IS a report run.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { parseOr400, LOAD_STATUSES, INVOICE_STATUSES } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { captureError } from "@/lib/observe";
import { MoneyError } from "@/lib/money";
import { resolveFields, rowsToCsv, summaryToCsv } from "@/lib/report-fields";
import { runRowReport } from "@/lib/report-run";
import {
  AGG_DIMS,
  buildAggregateSql,
  toAggGroup,
  GROUP_CAP,
  type AggDim,
  type AggRawRow,
} from "@/lib/report-aggregate";
import { sanitizeReportTitle } from "@/lib/report-email-shared";
import { sendReportEmail } from "@/lib/report-email";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish();
// Mirrors the run route's schema (same report contract) + delivery fields.
const emailSchema = z.object({
  fields: z.array(z.string()).min(1, "Pick at least one field"),
  filters: z
    .object({
      createdFrom: isoDate, createdTo: isoDate,
      deliveredFrom: isoDate, deliveredTo: isoDate,
      status: z.array(z.enum(LOAD_STATUSES)).nullish(),
      driverId: z.string().nullish(),
      invoiceStatus: z.array(z.enum(INVOICE_STATUSES)).nullish(),
    })
    .default({}),
  groupBy: z
    .array(z.enum(AGG_DIMS))
    .max(2, "At most two group-by dimensions")
    .transform((arr) => [...new Set(arr)])
    .nullish(),
  to: z.string().trim().email("Enter a valid email address").max(320),
  title: z.string().max(200).nullish(),
  requestId: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const rl = await checkRateLimit("reportRun", org.orgId);
  if (!rl.ok) return rateLimitedResponse(rl);

  const body = await request.json().catch(() => null);
  const parsed = parseOr400(emailSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  const reportTitle = sanitizeReportTitle(parsed.title);
  const dims = (parsed.groupBy ?? []) as AggDim[];
  const mode = dims.length > 0 ? ("summary" as const) : ("rows" as const);

  try {
    // ── Re-run the report server-side (authoritative data, same runners) ──
    let csv: string;
    if (mode === "summary") {
      const sql = buildAggregateSql(org.orgId, dims, {
        createdFrom: parsed.filters.createdFrom, createdTo: parsed.filters.createdTo,
        deliveredFrom: parsed.filters.deliveredFrom, deliveredTo: parsed.filters.deliveredTo,
        status: parsed.filters.status, invoiceStatus: parsed.filters.invoiceStatus,
        driverId: parsed.filters.driverId,
      });
      const raw = await withOrg(org.orgId, (tx) => tx.$queryRaw<AggRawRow[]>(sql));
      if (raw.length > GROUP_CAP) {
        return NextResponse.json(
          { error: `Too many groups (${GROUP_CAP}+). Narrow your date range or filters.` },
          { status: 400 }
        );
      }
      csv = summaryToCsv(dims, raw.map((r) => toAggGroup(r, dims)));
    } else {
      const fields = resolveFields(parsed.fields);
      if (fields.length === 0) {
        return NextResponse.json({ error: "No valid report fields requested." }, { status: 400 });
      }
      const { rows, notices } = await runRowReport(org.orgId, parsed.filters);
      // The interactive report may show degraded money next to a visible
      // notice; an email cannot — the recipient would receive blank money
      // cells with no explanation. Refuse instead of delivering them.
      if (notices.length > 0) {
        return NextResponse.json(
          { error: "Some Loads in this report have money that failed validation. Fix them before emailing." },
          { status: 400 }
        );
      }
      csv = rowsToCsv(fields, rows);
    }

    const delivery = await sendReportEmail(org, {
      to: parsed.to,
      vm: { reportTitle, mode, senderEmail: org.email },
      csv,
      requestId: parsed.requestId,
    });

    if (delivery.status === "send_failed") {
      return NextResponse.json(
        { error: "The email could not be sent. Nothing was delivered — try again." },
        { status: 502 }
      );
    }
    if (delivery.status === "send_unconfirmed") {
      return NextResponse.json(
        { error: "The email service did not confirm delivery. Check with the recipient before sending again." },
        { status: 502 }
      );
    }
    return NextResponse.json({ sent: delivery.status === "sent", duplicate: delivery.status === "duplicate" });
  } catch (error) {
    if (error instanceof MoneyError) {
      return NextResponse.json({ error: "Aggregate total is out of range." }, { status: 400 });
    }
    captureError(error, { scope: "api.reports.email", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to email the report" }, { status: 500 });
  }
}
