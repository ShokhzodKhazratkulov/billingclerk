import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import { readGmailCustomerUpdateWorkspace } from "@/lib/gmail/customer-update-policy";
import { resolveGmailCustomerUpdateDelivery } from "@/lib/gmail/customer-update-resolution";
import {
  gmailCustomerUpdateLoadIdSchema,
  gmailCustomerUpdateResolutionSchema,
} from "@/lib/gmail/customer-update-validation";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  const load = gmailCustomerUpdateLoadIdSchema.safeParse((await params).id);
  if (!load.success) {
    return NextResponse.json({ error: "Invalid load" }, { status: 400 });
  }
  const input = gmailCustomerUpdateResolutionSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!input.success) {
    return NextResponse.json(
      {
        error:
          input.error.issues[0]?.message ?? "Invalid delivery resolution",
        code: "invalid_resolution",
      },
      { status: 400 }
    );
  }
  const loadId = load.data;

  try {
    const before = await readGmailCustomerUpdateWorkspace(org, loadId);
    if (before.kind === "not_found") {
      return NextResponse.json(
        { error: "Customer update delivery not found" },
        { status: 404 }
      );
    }
    if (before.kind === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const policy = before.workspace.policy;
    if (!policy) {
      return NextResponse.json(
        { error: "Customer update delivery not found" },
        { status: 404 }
      );
    }
    const delivery = before.workspace.deliveries.find(
      (row) => row.id === input.data.deliveryId
    );
    if (!delivery) {
      return NextResponse.json(
        { error: "Customer update delivery not found" },
        { status: 404 }
      );
    }
    if (input.data.action === "retry-anyway") {
      if (policy.gmailConnectionId !== delivery.gmailConnectionId) {
        return NextResponse.json(
          {
            error:
              "The policy sender changed after this delivery. Resolve it without retrying.",
            code: "delivery_mailbox_changed",
          },
          { status: 409 }
        );
      }
      const access = await requireGmailConnectionAccess(
        org,
        delivery.gmailConnectionId,
        "send"
      );
      if (!access.ok) {
        return NextResponse.json(
          {
            error:
              access.code === "not_found"
                ? "Gmail account not found"
                : "Forbidden",
            code: access.code,
          },
          { status: access.status }
        );
      }
      if (access.connection.status !== GMAIL_CONNECTION_STATUSES.ACTIVE) {
        return NextResponse.json(
          {
            error: "Reconnect this Gmail account before retrying delivery",
            code: "gmail_connection_unavailable",
          },
          { status: 409 }
        );
      }
    }

    const result = await resolveGmailCustomerUpdateDelivery({
      actor: org,
      loadId,
      deliveryId: input.data.deliveryId,
      action: input.data.action,
      audit: {
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
    });
    if (result.kind === "not_found") {
      return NextResponse.json(
        { error: "Customer update delivery not found" },
        { status: 404 }
      );
    }
    if (result.kind === "conflict") {
      return NextResponse.json(
        {
          error: "This delivery was already resolved or is not unknown",
          code: "resolution_conflict",
        },
        { status: 409 }
      );
    }
    if (result.kind === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (result.kind !== "ok") {
      const errors = {
        load_terminal:
          "This email cannot be retried for a completed load.",
        load_ineligible:
          "This load is not currently eligible for an automatic update.",
        gmail_connection_unavailable:
          "Reconnect the original Gmail account before retrying delivery.",
      } as const;
      return NextResponse.json(
        { error: errors[result.kind], code: result.kind },
        { status: 409 }
      );
    }
    const after = await readGmailCustomerUpdateWorkspace(org, loadId);
    if (after.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (after.kind === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json(after.workspace);
  } catch (error) {
    captureError(error, {
      scope: "api.loads.customer-updates.resolve",
      extra: { orgId: org.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to resolve customer update delivery" },
      { status: 500 }
    );
  }
}
