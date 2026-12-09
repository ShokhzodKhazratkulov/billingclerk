import { NextResponse } from "next/server";
import prisma from "@/lib/db";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import { requireMobileContext } from "@/lib/mobile/context";
import { withOrg } from "@/lib/with-org";

import { publicMapboxToken } from "@/lib/trips/mapbox-navigation-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const ctx = await requireMobileContext();
  if (ctx instanceof NextResponse) return ctx;

  const [user, org, driver] = await Promise.all([
    prisma.user.findUnique({
      where: { id: ctx.userId },
      select: { name: true, email: true, image: true },
    }),
    withOrg(ctx.orgId, (tx) =>
      tx.organization.findFirst({
        where: { id: ctx.orgId },
        select: { name: true },
      })
    ),
    ctx.driverId
      ? withOrg(ctx.orgId, (tx) =>
          tx.driver.findFirst({
            where: { id: ctx.driverId!, orgId: ctx.orgId, status: "Active" },
            select: {
              name: true,
              availabilityStatus: true,
              availabilityNote: true,
              availabilityUpdatedAt: true,
            },
          })
        )
      : Promise.resolve(null),
  ]);

  if (ctx.role === "driver" && !driver) {
    return NextResponse.json(
      { error: "Your driver profile is not linked to this account. Ask an administrator for help." },
      { status: 403 }
    );
  }

  return NextResponse.json({
    user: {
      id: ctx.userId,
      // A driver operates under the matched Driver record, not the account's
      // historical Better Auth display name. The verified email remains the
      // linkage boundary; this only fixes the operational identity rendered
      // throughout the native app.
      name: ctx.role === "driver" ? (driver?.name ?? null) : (user?.name ?? null),
      email: user?.email ?? ctx.email,
      image: user?.image ?? null,
    },
    // Fallback label only; a tenant's configured name always wins.
    organization: { id: ctx.orgId, name: org?.name ?? "Haulspan" },
    role: ctx.role,
    driverId: ctx.driverId,
    driverAvailability: driver,
    capabilities: mobileCapabilitiesForRole(ctx.role),
    mapboxPublicToken: publicMapboxToken(),
  });
}
