import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import {
  mobileExpenseSubmitSchema,
  readDriverExpenses,
  submitDriverExpense,
  type ExpenseSubmitResult,
} from "@/lib/mobile/expense-server";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function submitFailure(result: Exclude<ExpenseSubmitResult, { ok: true }>) {
  switch (result.reason) {
    case "no_driver_profile":
      return NextResponse.json(
        { error: "Your driver profile is not linked to this account." },
        { status: 403 }
      );
    case "load_not_found":
      return NextResponse.json(
        { error: "That load is not assigned to you." },
        { status: 404 }
      );
    case "idempotency_collision":
      return NextResponse.json(
        { error: "This request ID was already used for a different expense." },
        { status: 409 }
      );
  }
}

/** The expense window. A driver sees only their own claims; an office actor
 *  with `expenses.approve` sees the org. Scope comes from the authenticated
 *  context, never from a query parameter. */
export async function GET() {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  const capabilities = mobileCapabilitiesForRole(actor.role);
  const canApprove = capabilities.includes("expenses.approve");
  if (!canApprove && !capabilities.includes("expenses.submit")) {
    return NextResponse.json(
      { error: "You do not have access to expenses." },
      { status: 403 }
    );
  }

  try {
    const payload = await withOrg(actor.orgId, (tx) =>
      readDriverExpenses(actor, { canApprove }, tx)
    );
    // The client draws the submit form only when this is true; POST re-checks
    // the same capability, so the flag can never grant what the server refuses.
    return NextResponse.json({
      ...payload,
      canSubmit: capabilities.includes("expenses.submit"),
    });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.finance.expenses.GET",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json({ error: "Failed to load expenses" }, { status: 500 });
  }
}

/** Submit one expense claim. Requires `expenses.submit` — an office actor who
 *  can only approve cannot file a claim on a driver's behalf. */
export async function POST(request: NextRequest) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  if (!mobileCapabilitiesForRole(actor.role).includes("expenses.submit")) {
    return NextResponse.json(
      { error: "You do not have permission to submit expenses." },
      { status: 403 }
    );
  }

  const parsed = mobileExpenseSubmitSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid expense" },
      { status: 400 }
    );
  }

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      submitDriverExpense(
        actor,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return result.ok ? NextResponse.json(result) : submitFailure(result);
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.finance.expenses.POST",
      extra: { orgId: actor.orgId },
    });
    return NextResponse.json({ error: "Failed to submit expense" }, { status: 500 });
  }
}
