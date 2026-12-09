import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { clientIp } from "@/lib/client-ip";
import { logAction } from "@/lib/audit";
import { MoneyError } from "@/lib/money";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import {
  ACCESSORIAL_WRITE_ROLES,
  AccessorialError,
  createLoadAccessorial,
  listLoadAccessorials,
  mutateLoadAccessorial,
  type CreateAccessorialInput,
  type MutateAccessorialInput,
} from "@/lib/revenue/accessorials";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

function errorResponse(error: unknown, scope: string, orgId: string): NextResponse {
  if (error instanceof MoneyError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof AccessorialError) {
    const status = error.reason === "not_found"
      ? 404
      : error.reason === "approval_forbidden"
        ? 403
        : error.reason === "duplicate" || error.reason === "already_billed"
          ? 409
          : 400;
    return NextResponse.json({ error: error.message, reason: error.reason }, { status });
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const detail = `${error.message} ${JSON.stringify(error.meta ?? {})}`;
    if (detail.includes("freezes its accessorial ledger")) {
      return NextResponse.json(
        { error: "This invoice is already billed; its accessorial lines are frozen", reason: "already_billed" },
        { status: 409 },
      );
    }
    if (error.code === "P2002") {
      return NextResponse.json(
        { error: "An active accessorial of this type already exists for this load and vehicle", reason: "duplicate" },
        { status: 409 },
      );
    }
  }
  captureError(error, { scope, extra: { orgId } });
  return NextResponse.json({ error: "Accessorial request failed" }, { status: 500 });
}

export async function GET(_request: NextRequest, { params }: Context) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  const { id: loadId } = await params;
  if (!loadId) return NextResponse.json({ error: "load id required" }, { status: 400 });

  try {
    const accessorials = await withOrg(org.orgId, (tx) =>
      listLoadAccessorials(tx, org.orgId, loadId)
    );
    return NextResponse.json({ accessorials });
  } catch (error) {
    return errorResponse(error, "api.loads.accessorials.GET", org.orgId);
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const org = await requireRole([...ACCESSORIAL_WRITE_ROLES]);
  if (org instanceof NextResponse) return org;
  const { id: loadId } = await params;
  if (!loadId) return NextResponse.json({ error: "load id required" }, { status: 400 });

  try {
    const body: unknown = await request.json().catch(() => null);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "JSON object required" }, { status: 400 });
    }
    const input = body as Record<string, unknown>;
    const result = await withOrg(org.orgId, async (tx) => {
      const accessorial = input.action === "create"
        ? await createLoadAccessorial(tx, org.orgId, loadId, input as unknown as CreateAccessorialInput)
        : await mutateLoadAccessorial(tx, org.orgId, loadId, org.role, input as unknown as MutateAccessorialInput);

      await logAction(
        org,
        {
          action: `load.accessorial.${String(input.action)}`,
          entityType: "LoadAccessorial",
          entityId: accessorial.id,
          changes: {
            after: {
              loadId,
              kind: accessorial.kind,
              amountCents: accessorial.amountCents,
              billable: accessorial.billable,
              brokerApproved: accessorial.brokerApproved,
              voidedAt: accessorial.voidedAt,
            },
          },
          route: "POST /api/loads/[id]/accessorials",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx,
      );
      return accessorial;
    });
    return NextResponse.json({ accessorial: result }, { status: input.action === "create" ? 201 : 200 });
  } catch (error) {
    return errorResponse(error, "api.loads.accessorials.POST", org.orgId);
  }
}
