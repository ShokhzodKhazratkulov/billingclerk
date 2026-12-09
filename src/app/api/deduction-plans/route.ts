/**
 * Deduction plans — amortized one-off driver deductions ("Penalty $833.34,
 * Split/2") drawn down across consecutive statements (Phase S). This route is
 * the CONFIG surface; the statement engine (statement.ts) later draws the
 * installments at assembly and advances appliedCents at finalize.
 *
 * GET  /api/deduction-plans?driverId=…   org-scoped list, newest first.
 * POST /api/deduction-plans              create; perInstallmentCents is computed
 *   server-side via money.splitCents (half-up; last installment absorbs the
 *   remainder) so the client can never send a wrong amortization.
 * PATCH /api/deduction-plans             { id, action:"cancel" } cancels ONLY
 *   while Active; { id, description } edits the label. No hard DELETE — a plan
 *   with drawn lines is payroll history.
 *
 * Deduction config changes driver pay, so ALL methods are role-gated to
 * admin/accountant (owner bypasses). Every write runs inside one withOrg tx with
 * a logAction audit sharing that tx (RLS GUC), matching /api/jobs/retry.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import {
  parseOr400,
  deductionPlanCreateSchema,
  deductionPlanUpdateSchema,
} from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { splitCents } from "@/lib/money";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const driverId = request.nextUrl.searchParams.get("driverId");
  try {
    const plans = await withOrg(org.orgId, (tx) =>
      tx.deductionPlan.findMany({
        where: { orgId: org.orgId, ...(driverId ? { driverId } : {}) },
        orderBy: { createdAt: "desc" },
      })
    );
    return NextResponse.json(plans);
  } catch (error) {
    captureError(error, { scope: "api.deduction-plans.GET" });
    return NextResponse.json({ error: "Failed to fetch deduction plans" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const data = parseOr400(deductionPlanCreateSchema, await request.json().catch(() => ({})));
  if (data instanceof NextResponse) return data;

  // Half-up amortization lives in money.ts — never inline division. The last
  // installment absorbs the remainder; we persist the per-installment magnitude
  // (splitCents[0]) so every draw is uniform and the final one reconciles the
  // total. TODO(statement.ts): if the engine grows a plan-aware split, swap to it.
  const perInstallmentCents = splitCents(data.totalAmountCents, data.installments)[0];

  try {
    const plan = await withOrg(org.orgId, async (tx) => {
      // Validate the driver belongs to this org (RLS already scopes, but a
      // cross-org driverId should 404, not create an orphan plan).
      const driver = await tx.driver.findFirst({
        where: { id: data.driverId, orgId: org.orgId },
        select: { id: true },
      });
      if (!driver) return null;

      const created = await tx.deductionPlan.create({
        data: {
          orgId: org.orgId,
          driverId: data.driverId,
          description: data.description,
          totalAmountCents: data.totalAmountCents,
          installments: data.installments,
          perInstallmentCents,
          // appliedCents defaults 0; status defaults Active (schema).
        },
      });
      await logAction(
        org,
        {
          action: "deductionPlan.create",
          entityType: "DeductionPlan",
          entityId: created.id,
          changes: { after: { driverId: created.driverId, totalAmountCents: created.totalAmountCents, installments: created.installments } },
          route: "POST /api/deduction-plans",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return created;
    });

    if (!plan) {
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    }
    return NextResponse.json(plan, { status: 201 });
  } catch (error) {
    captureError(error, { scope: "api.deduction-plans.POST" });
    return NextResponse.json({ error: "Failed to create deduction plan" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const data = parseOr400(deductionPlanUpdateSchema, await request.json().catch(() => ({})));
  if (data instanceof NextResponse) return data;

  try {
    const result = await withOrg(org.orgId, async (tx) => {
      if (data.action === "cancel") {
        // Cancel ONLY while Active — a Completed/already-Cancelled plan is
        // frozen. Scope by status in the WHERE so an illegal cancel matches 0
        // rows (409), never silently mutates a settled plan.
        const upd = await tx.deductionPlan.updateMany({
          where: { id: data.id, orgId: org.orgId, status: "Active" },
          data: { status: "Cancelled" },
        });
        if (upd.count === 0) return { status: "conflict" as const };
        await logAction(
          org,
          {
            action: "deductionPlan.cancel",
            entityType: "DeductionPlan",
            entityId: data.id,
            route: "PATCH /api/deduction-plans",
            ip: clientIp(request),
            userAgent: request.headers.get("user-agent") ?? undefined,
          },
          tx
        );
        return { status: "ok" as const };
      }

      // Description edit — allowed in any status (relabeling history is safe).
      const upd = await tx.deductionPlan.updateMany({
        where: { id: data.id, orgId: org.orgId },
        data: { description: data.description },
      });
      if (upd.count === 0) return { status: "notfound" as const };
      await logAction(
        org,
        {
          action: "deductionPlan.update",
          entityType: "DeductionPlan",
          entityId: data.id,
          changes: { after: { description: data.description } },
          route: "PATCH /api/deduction-plans",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { status: "ok" as const };
    });

    if (result.status === "conflict") {
      return NextResponse.json(
        { error: "Only an Active plan can be cancelled" },
        { status: 409 }
      );
    }
    if (result.status === "notfound") {
      return NextResponse.json({ error: "Deduction plan not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, { scope: "api.deduction-plans.PATCH" });
    return NextResponse.json({ error: "Failed to update deduction plan" }, { status: 500 });
  }
}
