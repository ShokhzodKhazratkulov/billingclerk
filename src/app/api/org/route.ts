/**
 * Org profile / branding (Phase 7 #4) — the company-identity record that feeds
 * the invoice/settlement PDF header.
 *
 * GET   → the caller's org profile (name + branding fields + logoKey). Any
 *         member may read it (requireOrgSession) — it's company chrome, not
 *         secrets, and the PDF header shows it to brokers anyway.
 * PATCH → update name/branding. owner/admin only (requireRole) and scoped by
 *         id = session.orgId — orgId comes from the session, NEVER the client,
 *         so no member can edit another org's branding.
 *
 * Organization is BOOTSTRAP_EXEMPT (keyed by its own id, no orgId column), so
 * it carries no RLS policy — the app-code id scope IS the tenant boundary here.
 * That's why every access pins `where: { id: org.orgId }` explicitly.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { parseOr400, orgUpdateSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROFILE_SELECT = {
  id: true,
  name: true,
  logoKey: true,
  usDot: true,
  mcNumber: true,
  address: true,
  phone: true,
  remitTo: true,
} as const;

export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;

  try {
    const profile = await prisma.organization.findUnique({
      where: { id: org.orgId },
      select: PROFILE_SELECT,
    });
    if (!profile) {
      return NextResponse.json({ error: "Organization not found" }, { status: 404 });
    }
    return NextResponse.json(profile);
  } catch (error) {
    captureError(error, { scope: "api.org.GET", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to load organization" }, { status: 500 });
  }
}

/** Trim + empty→null so a cleared field stores NULL, not "". name is required
 *  by the schema, so it's never emptied here. */
function normalize(v: string | null | undefined): string | null | undefined {
  if (v === undefined) return undefined; // not sent → leave unchanged
  if (v === null) return null;
  const t = v.trim();
  return t === "" ? null : t;
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  const body = await request.json().catch(() => ({}));
  const parsed = parseOr400(orgUpdateSchema, body);
  if (parsed instanceof NextResponse) return parsed;

  // Build a data object with ONLY the sent fields, normalized. name is trimmed
  // by the schema and required-when-present, so it's passed through as-is.
  const data: Record<string, string | null> = {};
  if (parsed.name !== undefined) data.name = parsed.name;
  for (const key of ["usDot", "mcNumber", "address", "phone", "remitTo"] as const) {
    const n = normalize(parsed[key]);
    if (n !== undefined) data[key] = n;
  }
  // logoKey is never client-supplied (IDOR — a caller could point at another
  // org's object). The upload route SETS it server-side; PATCH can only CLEAR
  // it, via the removeLogo flag.
  if (parsed.removeLogo === true) data.logoKey = null;

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  try {
    // updateMany scoped by id keeps the write tenant-safe even though
    // Organization has no RLS. Audit inside a withOrg tx (logAction needs the
    // GUC-carrying tx; AuditLog IS RLS-governed).
    const updated = await prisma.organization.update({
      where: { id: org.orgId },
      data,
      select: PROFILE_SELECT,
    });
    await withOrg(org.orgId, (tx) =>
      logAction(
        org,
        {
          action: "org.update",
          entityType: "Organization",
          entityId: org.orgId,
          route: "PATCH /api/org",
          changes: { after: data },
        },
        tx
      )
    );
    return NextResponse.json(updated);
  } catch (error) {
    captureError(error, { scope: "api.org.PATCH", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to update organization" }, { status: 500 });
  }
}
