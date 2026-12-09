/**
 * Role-based authorization, layered on requireOrgSession. RBAC is per-ORG: the
 * role lives on UserOrganization, so the same person can be owner of one org and
 * accountant of another. requireOrgSession already resolved {orgId, role}; this
 * just gates on that role.
 *
 * Design choices:
 *  - `owner` bypasses every check (can never be locked out of their own org).
 *  - Guards are COARSE (role gates the route, not individual fields) — field-
 *    level rules can tighten later without changing this surface.
 *
 * Usage:
 *   const ctx = await requireRole(["owner", "admin"]);
 *   if (ctx instanceof NextResponse) return ctx; // 401/403, short-circuit
 *   // ...ctx.orgId / ctx.role guaranteed, caller authorized
 */
import { NextResponse } from "next/server";
import { requireOrgSession, type OrgSession } from "./require-auth";
import type { Role } from "./role-types";

export type { Role } from "./role-types";

export async function requireRole(allowed: Role[]): Promise<OrgSession | NextResponse> {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org; // 401 (no session) or 403 (no org)

  // Owner is omnipotent within their org.
  if (org.role === "owner") return org;

  if (!allowed.includes(org.role as Role)) {
    return NextResponse.json(
      { error: "Forbidden", need: allowed, have: org.role },
      { status: 403 }
    );
  }
  return org;
}
