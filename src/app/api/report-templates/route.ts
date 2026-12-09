/**
 * Saved report templates (P-D.2). A named report-builder config (fields +
 * filters + sort) the accountant can re-run with one click.
 *
 * GET    /api/report-templates           → list this org's templates (name + config)
 * POST   /api/report-templates           → save/rename { name, config } (upsert by name)
 * DELETE /api/report-templates?id=<id>    → delete one
 *
 * Role-gated to billing roles (admin/accountant; owner bypasses). ReportTemplate
 * is RLS-governed → all DB work runs inside withOrg(orgId), so a template can
 * never be read/written across orgs even if an id/name is forged.
 *
 * The saved config's field keys are validated against the registry on SAVE (and
 * again on use), so a stale/forged field can't be persisted as a real column.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";
import { resolveFields } from "@/lib/report-fields";
import { AGG_DIMS } from "@/lib/report-aggregate";
import { captureError } from "@/lib/observe";
import { clientIp } from "@/lib/client-ip";
import { logAction } from "@/lib/audit";
import { z } from "zod";
import type { Prisma } from "@prisma/client";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish();
const configSchema = z.object({
  fields: z.array(z.string()).min(1),
  // Closed filter schema (mirrors /api/reports/run) — so a saved config holds
  // EXACTLY the keys the readers honor; extra/garbage keys are stripped, not
  // persisted. Makes "validated on save" actually true (was z.record unknown).
  filters: z
    .object({
      createdFrom: isoDate, createdTo: isoDate,
      deliveredFrom: isoDate, deliveredTo: isoDate,
      status: z.array(z.string()).nullish(),
      driverId: z.string().nullish(),
      invoiceStatus: z.array(z.string()).nullish(),
    })
    .default({}),
  sort: z.object({ key: z.string(), desc: z.boolean() }).nullish(),
  // Summary-mode config (P-C.2), OPTIONAL for backward compat: an OLD template
  // saved before this field has no groupBy key and loads unchanged (a row-level
  // template). z.enum over the SAME AggDim whitelist the run route uses, deduped
  // + capped at 2 — a forged/unknown dim can't be persisted.
  groupBy: z
    .array(z.enum(AGG_DIMS))
    .max(2)
    .transform((arr) => [...new Set(arr)])
    .nullish(),
});
const saveSchema = z.object({
  name: z.string().min(1, "Name is required").max(80),
  config: configSchema,
});

/** Audit the template's SHAPE, never its filter values. A saved report can
 * contain driver/customer/date filters, so copying config into AuditLog would
 * create a second, unnecessarily broad operational-data store. */
function reportConfigAuditSummary(value: unknown) {
  const config = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const fields = Array.isArray(config.fields)
    ? config.fields.filter((field): field is string => typeof field === "string")
    : [];
  const groupBy = Array.isArray(config.groupBy)
    ? config.groupBy.filter((field): field is string => typeof field === "string")
    : [];
  const filters = config.filters && typeof config.filters === "object" && !Array.isArray(config.filters)
    ? config.filters as Record<string, unknown>
    : {};
  const sort = config.sort && typeof config.sort === "object" && !Array.isArray(config.sort)
    ? config.sort as Record<string, unknown>
    : null;
  return {
    fieldCount: fields.length,
    filterKeys: Object.keys(filters).sort(),
    groupBy,
    sortKey: typeof sort?.key === "string" ? sort.key : null,
    sortDescending: typeof sort?.desc === "boolean" ? sort.desc : null,
  };
}

export async function GET() {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const templates = await withOrg(org.orgId, (tx) =>
      tx.reportTemplate.findMany({
        where: { orgId: org.orgId },
        orderBy: { name: "asc" },
        select: { id: true, name: true, config: true, updatedAt: true },
      })
    );
    return NextResponse.json(templates);
  } catch (error) {
    captureError(error, { scope: "api.report-templates.GET" });
    return NextResponse.json({ error: "Failed to fetch report templates" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const body = await request.json().catch(() => null);
  const parsed = parseOr400(saveSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  // Drop unknown field keys before persisting — a saved template must only hold
  // real registry fields (same contract the run endpoint enforces).
  const validKeys = resolveFields(parsed.config.fields).map((f) => f.key);
  if (validKeys.length === 0) {
    return NextResponse.json({ error: "Template has no valid report fields." }, { status: 400 });
  }
  // Validate sort.key against the registry too — drop a stale/unknown sort.
  const sort =
    parsed.config.sort && resolveFields([parsed.config.sort.key]).length === 1
      ? parsed.config.sort
      : null;

  // Build the stored config from PARSED values only (validated fields + the
  // closed filter set + a checked sort + the whitelisted groupBy) — never spread
  // the raw input, so the persisted row is exactly the shape the readers honor.
  // groupBy is omitted from the stored object when absent/empty (a row-level
  // template stays byte-identical to a pre-C.2 save). Cast to Prisma's JSON input
  // type (plain JSON-safe; Zod's object type doesn't satisfy InputJsonValue).
  const groupBy = parsed.config.groupBy && parsed.config.groupBy.length ? parsed.config.groupBy : undefined;
  const config = { fields: validKeys, filters: parsed.config.filters, sort, ...(groupBy ? { groupBy } : {}) } as unknown as Prisma.InputJsonValue;

  try {
    // Upsert by (orgId, name): saving with an existing name overwrites it (rename =
    // save under a new name). Done inside withOrg so the unique (orgId,name) +
    // RLS both apply.
    const saved = await withOrg(org.orgId, async (tx) => {
      const existing = await tx.reportTemplate.findUnique({
        where: { orgId_name: { orgId: org.orgId, name: parsed.name } },
        select: { id: true, name: true, config: true },
      });
      const result = await tx.reportTemplate.upsert({
        where: { orgId_name: { orgId: org.orgId, name: parsed.name } },
        create: { orgId: org.orgId, name: parsed.name, config, createdBy: org.userId },
        update: { config },
        select: { id: true, name: true, config: true, updatedAt: true },
      });
      await logAction(
        org,
        {
          action: "reportTemplate.save",
          entityType: "ReportTemplate",
          entityId: result.id,
          changes: {
            before: existing
              ? { name: existing.name, ...reportConfigAuditSummary(existing.config) }
              : null,
            after: { name: result.name, ...reportConfigAuditSummary(result.config) },
          },
          route: "POST /api/report-templates",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return result;
    });
    return NextResponse.json(saved);
  } catch (error) {
    captureError(error, { scope: "api.report-templates.POST" });
    return NextResponse.json({ error: "Failed to save report template" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  try {
    // deleteMany scoped to (id, orgId): RLS already isolates, but the explicit
    // orgId is defense-in-depth, and deleteMany returns count=0 (not a throw) if
    // the id isn't this org's — so a forged id is a clean no-op, never an error.
    const deleted = await withOrg(org.orgId, async (tx) => {
      const existing = await tx.reportTemplate.findFirst({
        where: { id, orgId: org.orgId },
        select: { id: true, name: true, config: true },
      });
      if (!existing) return false;
      const res = await tx.reportTemplate.deleteMany({ where: { id, orgId: org.orgId } });
      if (res.count !== 1) return false;
      await logAction(
        org,
        {
          action: "reportTemplate.delete",
          entityType: "ReportTemplate",
          entityId: existing.id,
          changes: {
            before: { name: existing.name, ...reportConfigAuditSummary(existing.config) },
            after: null,
          },
          route: "DELETE /api/report-templates",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return true;
    });
    if (!deleted) return NextResponse.json({ error: "Template not found" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, { scope: "api.report-templates.DELETE" });
    return NextResponse.json({ error: "Failed to delete report template" }, { status: 500 });
  }
}
