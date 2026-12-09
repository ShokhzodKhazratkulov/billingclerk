import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import {
  executeMobileMarkPaid,
  mobileMarkPaidSchema,
  type MarkPaidCommandResult,
} from "@/lib/mobile/finance-mutations";
import { MARK_PAID_INELIGIBLE_LABEL } from "@/lib/mark-paid-eligibility";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { paymentCutoverResponse } from "@/lib/payments/payment-route-support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failureResponse(result: Exclude<MarkPaidCommandResult, { ok: true }>) {
  switch (result.reason) {
    case "not_found":
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    case "forbidden":
      return NextResponse.json(
        { error: "You do not have permission to record payments." },
        { status: 403 }
      );
    case "idempotency_collision":
      return NextResponse.json(
        { error: "This request ID was already used for a different payment." },
        { status: 409 }
      );
    case "ineligible":
      return NextResponse.json(
        {
          error: `This load cannot be marked paid — ${MARK_PAID_INELIGIBLE_LABEL[result.detail]}.`,
          reason: result.detail,
        },
        { status: 409 }
      );
    case "amount_required":
      return NextResponse.json(
        { error: "A measured payment amount is required." },
        { status: 422 }
      );
  }
}

/**
 * Book a payment against one load from the native app.
 *
 * The whole command — replay check, eligibility re-read, the `markPaidTx`
 * write, the command ledger row, and the audit entry — runs in ONE RLS-scoped
 * transaction, so a retry can never observe a half-applied payment.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ loadId: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  const parsed = mobileMarkPaidSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid payment command" },
      { status: 400 }
    );
  }
  const { loadId } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      executeMobileMarkPaid(
        actor,
        loadId,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return result.ok ? NextResponse.json(result) : failureResponse(result);
  } catch (error) {
    const cutover = paymentCutoverResponse(error);
    if (cutover) return cutover;
    captureError(error, {
      scope: "api.mobile.finance.markPaid.POST",
      extra: { orgId: actor.orgId, loadId },
    });
    return NextResponse.json({ error: "Failed to record payment" }, { status: 500 });
  }
}
