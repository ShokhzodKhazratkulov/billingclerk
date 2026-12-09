import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import {
  MobileDeviceRegistrationConflict,
  registerMobileDevice,
  revokeMobileDevice,
} from "@/lib/mobile/mobile-device";
import { requireMobileContext } from "@/lib/mobile/context";
import {
  mobileDeviceInputSchema,
  mobileDeviceRevokeInputSchema,
} from "@/lib/mobile/operations-contract";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = mobileDeviceInputSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid device" },
      { status: 400 }
    );
  }
  try {
    const device = await withOrg(actor.orgId, (tx) =>
      registerMobileDevice(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return NextResponse.json({ ok: true, device });
  } catch (error) {
    if (error instanceof MobileDeviceRegistrationConflict) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    captureError(error, {
      scope: "api.mobile.devices.PUT",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to register mobile device" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = mobileDeviceRevokeInputSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid device" },
      { status: 400 }
    );
  }
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      revokeMobileDevice(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return NextResponse.json({ ok: true, revoked: result.revoked });
  } catch (error) {
    if (error instanceof MobileDeviceRegistrationConflict) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    captureError(error, {
      scope: "api.mobile.devices.DELETE",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to remove mobile device" },
      { status: 500 }
    );
  }
}
