import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import {
  decideDriverExpense,
  mobileExpenseDecisionSchema,
  type ExpenseDecisionResult,
} from "@/lib/mobile/expense-server";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function failureResponse(result: Exclude<ExpenseDecisionResult, { ok: true }>) {
  switch (result.reason) {
    case "not_found":
      return NextResponse.json({ error: "Expense not found" }, { status: 404 });
    case "self_approval":
      return NextResponse.json(
        { error: "You cannot decide an expense you submitted yourself." },
        { status: 403 }
      );
    case "already_decided":
      return NextResponse.json(
        {
          error: `This expense was already ${result.status.toLowerCase()}.`,
          status: result.status,
        },
        { status: 409 }
      );
  }
}

/**
 * Approve or reject one expense claim. Requires `expenses.approve`, AND the
 * server refuses a decision from the submitting account regardless of role —
 * nobody approves their own money.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ expenseId: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  if (!mobileCapabilitiesForRole(actor.role).includes("expenses.approve")) {
    return NextResponse.json(
      { error: "You do not have permission to decide expenses." },
      { status: 403 }
    );
  }

  const parsed = mobileExpenseDecisionSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid decision" },
      { status: 400 }
    );
  }
  const { expenseId } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      decideDriverExpense(
        actor,
        expenseId,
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
    captureError(error, {
      scope: "api.mobile.finance.expenses.decision.POST",
      extra: { orgId: actor.orgId, expenseId },
    });
    return NextResponse.json({ error: "Failed to record decision" }, { status: 500 });
  }
}
