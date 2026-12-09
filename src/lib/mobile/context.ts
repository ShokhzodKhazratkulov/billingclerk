import { NextResponse } from "next/server";
import { requireMemberSession, type OrgSession } from "@/lib/require-auth";
import type { Role } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export interface MobileContext extends OrgSession {
  role: Role;
  driverId: string | null;
}

const MOBILE_ROLES = new Set<Role>([
  "owner",
  "admin",
  "dispatcher",
  "accountant",
  "driver",
  "readonly",
]);

/**
 * Authenticated native-app context. A membership whose role is `driver` must
 * carry an explicit tenant-scoped Driver relation. Email is contact data, not
 * authorization: one verified user may act as a different Driver in each org.
 * Missing, inactive, cross-tenant, or role-drifted mappings fail closed.
 */
export async function requireMobileContext(): Promise<MobileContext | NextResponse> {
  const org = await requireMemberSession();
  if (org instanceof NextResponse) return org;

  if (!MOBILE_ROLES.has(org.role as Role)) {
    return NextResponse.json({ error: "Unsupported organization role" }, { status: 403 });
  }
  const role = org.role as Role;
  if (role !== "driver") return { ...org, role, driverId: null };

  const membership = await withOrg(org.orgId, (tx) =>
    tx.userOrganization.findUnique({
      where: { userId_orgId: { userId: org.userId, orgId: org.orgId } },
      select: {
        role: true,
        status: true,
        driverId: true,
        driver: { select: { id: true, status: true } },
      },
    })
  );
  if (
    !membership ||
    membership.role !== "driver" ||
    membership.status !== "active" ||
    !membership.driverId ||
    membership.driver?.id !== membership.driverId ||
    membership.driver.status !== "Active"
  ) {
    return NextResponse.json(
      { error: "Your driver profile is not linked to this account. Ask an administrator for help." },
      { status: 403 }
    );
  }

  return { ...org, role, driverId: membership.driverId };
}
