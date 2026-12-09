import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireGmailConnectionAccess } from "@/lib/gmail/access";
import {
  readGmailCustomerUpdateWorkspace,
  upsertGmailCustomerUpdatePolicy,
} from "@/lib/gmail/customer-update-policy";
import {
  gmailCustomerUpdateLoadIdSchema,
  gmailCustomerUpdatePolicySchema,
} from "@/lib/gmail/customer-update-validation";
import { GMAIL_CONNECTION_STATUSES } from "@/lib/gmail/types";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

async function loadIdFrom(context: RouteContext): Promise<string | null> {
  const parsed = gmailCustomerUpdateLoadIdSchema.safeParse(
    (await context.params).id
  );
  return parsed.success ? parsed.data : null;
}

function accessError(
  access: Extract<
    Awaited<ReturnType<typeof requireGmailConnectionAccess>>,
    { ok: false }
  >
): NextResponse {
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

export async function GET(
  _request: NextRequest,
  context: RouteContext
) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  const loadId = await loadIdFrom(context);
  if (!loadId) {
    return NextResponse.json({ error: "Invalid load" }, { status: 400 });
  }

  try {
    const result = await readGmailCustomerUpdateWorkspace(org, loadId);
    if (result.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (result.kind === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return NextResponse.json(result.workspace);
  } catch (error) {
    captureError(error, {
      scope: "api.loads.customer-updates.GET",
      extra: { orgId: org.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to load customer updates" },
      { status: 500 }
    );
  }
}

async function mutatePolicy(
  request: NextRequest,
  context: RouteContext
): Promise<NextResponse> {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  const loadId = await loadIdFrom(context);
  if (!loadId) {
    return NextResponse.json({ error: "Invalid load" }, { status: 400 });
  }
  const parsed = gmailCustomerUpdatePolicySchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "Invalid customer update settings",
        code: "invalid_settings",
      },
      { status: 400 }
    );
  }

  const access = await requireGmailConnectionAccess(
    org,
    parsed.data.gmailConnectionId,
    "send"
  );
  if (!access.ok) return accessError(access);
  if (
    parsed.data.enabled &&
    access.connection.status !== GMAIL_CONNECTION_STATUSES.ACTIVE
  ) {
    return NextResponse.json(
      {
        error: "Reconnect this Gmail account before using customer updates",
        code: "gmail_connection_unavailable",
      },
      { status: 409 }
    );
  }

  try {
    const result = await upsertGmailCustomerUpdatePolicy({
      actor: org,
      loadId,
      input: parsed.data,
      audit: {
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
    });
    if (result.kind === "ok") {
      return NextResponse.json({ policy: result.policy });
    }
    if (result.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    const errors = {
      stale: "Customer update settings changed. Refresh and try again.",
      busy: "An email is currently being delivered. Try again shortly.",
      resolution_required:
        "Resolve the unknown delivery before changing these settings.",
      load_terminal:
        "Customer updates cannot be activated for a completed load.",
      attachment_unavailable:
        "A valid rate confirmation is required for attachments.",
      gmail_connection_unavailable:
        "Reconnect this Gmail account before using customer updates.",
    } as const;
    return NextResponse.json(
      { error: errors[result.kind], code: result.kind },
      { status: 409 }
    );
  } catch (error) {
    captureError(error, {
      scope: "api.loads.customer-updates.mutate",
      extra: { orgId: org.orgId, loadId },
    });
    return NextResponse.json(
      { error: "Failed to save customer update settings" },
      { status: 500 }
    );
  }
}

export function PUT(
  request: NextRequest,
  context: RouteContext
): Promise<NextResponse> {
  return mutatePolicy(request, context);
}

export function PATCH(
  request: NextRequest,
  context: RouteContext
): Promise<NextResponse> {
  return mutatePolicy(request, context);
}
