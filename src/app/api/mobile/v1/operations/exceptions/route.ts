import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import {
  operationsExceptionCreateSchema,
  operationsExceptionUpdateSchema,
} from "@/lib/mobile/operations-contract";
import {
  createOperationsException,
  listOperationsExceptions,
  updateOperationsException,
} from "@/lib/mobile/operations-state";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  try {
    const exceptions = await withOrg(actor.orgId, (tx) =>
      listOperationsExceptions(actor, tx)
    );
    if (exceptions === null) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json({ exceptions });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.exceptions.GET",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json(
      { error: "Failed to load operations exceptions" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = operationsExceptionCreateSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid exception" },
      { status: 400 }
    );
  }
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      createOperationsException(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    if (result.ok) return NextResponse.json(result);
    if (result.reason === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (result.reason === "load_not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (result.reason === "vehicle_not_on_load") {
      return NextResponse.json(
        { error: "That vehicle is not assigned to this load." },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { error: "This request ID was already used for another exception." },
      { status: 409 }
    );
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.exceptions.POST",
      extra: { orgId: actor.orgId, loadId: parsed.data.loadId },
    });
    return NextResponse.json(
      { error: "Failed to report operations exception" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  const parsed = operationsExceptionUpdateSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid exception action" },
      { status: 400 }
    );
  }
  try {
    const result = await withOrg(actor.orgId, (tx) =>
      updateOperationsException(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    if (result.ok) return NextResponse.json(result);
    if (result.reason === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (result.reason === "not_waivable") {
      return NextResponse.json(
        { error: "Only a vehicle-level exception can be waived." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Exception not found" }, { status: 404 });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.operations.exceptions.PATCH",
      extra: { orgId: actor.orgId, exceptionId: parsed.data.exceptionId },
    });
    return NextResponse.json(
      { error: "Failed to update operations exception" },
      { status: 500 }
    );
  }
}
