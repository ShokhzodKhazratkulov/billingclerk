import { NextRequest, NextResponse } from "next/server";
import { logAction } from "@/lib/audit";
import { setArFollowUpPause } from "@/lib/ar-agent/follow-up-pause";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { invoiceCallLogSchema } from "@/lib/validation-invoice-actions";
import { parseOr400 } from "@/lib/validation";
import { withOrg } from "@/lib/with-org";

class ManualPauseAbort extends Error {
  constructor(
    readonly reason: "invalid_date" | "conflict",
    readonly detail: string
  ) {
    super(detail);
    this.name = "ManualPauseAbort";
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;
  const body = parseOr400(invoiceCallLogSchema, await request.json().catch(() => null));
  if (body instanceof NextResponse) return body;

  try {
    const result = await withOrg(org.orgId, async (tx) => {
      const load = await tx.load.findFirst({
        where: { id: body.loadId, orgId: org.orgId },
        select: { id: true, customerId: true },
      });
      if (!load) return { kind: "not_found" as const };

      let followUpKind: "promise" | "dispute-hold" | null = null;
      let pausedUntil: Date | null = null;
      if (body.outcome === "promise-to-pay" || body.outcome === "dispute") {
        if (!load.customerId) return { kind: "customer_required" as const };
        const customer = await tx.customer.findFirst({
          where: { id: load.customerId, orgId: org.orgId },
          select: { id: true },
        });
        if (!customer) return { kind: "customer_required" as const };
        const applied = await setArFollowUpPause(tx, {
          orgId: org.orgId,
          customerId: customer.id,
          outcome: body.outcome,
          promisedDate: body.promisedDate,
          now: new Date(),
          decidedBy: org.userId,
          sourceReplyId: null,
        });
        if (applied.kind === "error") {
          throw new ManualPauseAbort(applied.reason, applied.error);
        }
        followUpKind = applied.followUpKind;
        pausedUntil = applied.pausedUntil;
      }

      await logAction(org, {
        action: "invoice.call.log",
        entityType: "Load",
        entityId: load.id,
        changes: {
          note: body.note,
          outcome: body.outcome ?? null,
          promisedDate: body.promisedDate ?? null,
          followUpKind,
          pausedUntil: pausedUntil?.toISOString() ?? null,
        },
        route: "/api/invoices/call",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return {
        kind: "logged" as const,
        followUpKind,
        pausedUntil: pausedUntil?.toISOString() ?? null,
      };
    });

    if (result.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (result.kind === "customer_required") {
      return NextResponse.json({
        error: "Link this load to a Contact Book customer before pausing AR follow-up.",
      }, { status: 422 });
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof ManualPauseAbort) {
      return NextResponse.json(
        { error: error.detail },
        { status: error.reason === "invalid_date" ? 400 : 409 }
      );
    }
    captureError(error, { scope: "api.invoices.call.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to log invoice call" }, { status: 500 });
  }
}
