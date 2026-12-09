/**
 * Recurring deductions — per-driver per-statement charges (Admin Fee, Cargo &
 * Liability, ELD, IFTA, Truck Charge). charge = flatCents + perMileCents ×
 * statement's loaded miles (Phase S). This route is the CONFIG surface; the
 * statement engine applies active templates to every Draft assembly. Toggling
 * `active` never touches already-finalized statements.
 *
 * GET   /api/recurring-deductions?driverId=…   org-scoped list, newest first.
 * POST  /api/recurring-deductions              create; at least one of
 *   flatCents/perMileCents must be > 0 (zero-zero is meaningless).
 * PATCH /api/recurring-deductions              { id, active } toggle and/or
 *   { description/flatCents/perMileCents } edits.
 *
 * Deduction config changes driver pay, so ALL methods are role-gated to
 * admin/accountant (owner bypasses). Every write runs inside one withOrg tx with
 * a logAction audit sharing that tx (RLS GUC).
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import {
  parseOr400,
  recurringDeductionCreateSchema,
  recurringDeductionUpdateSchema,
} from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const driverId = request.nextUrl.searchParams.get("driverId");
  try {
    const items = await withOrg(org.orgId, (tx) =>
      tx.recurringDeduction.findMany({
        where: { orgId: org.orgId, ...(driverId ? { driverId } : {}) },
        orderBy: { createdAt: "desc" },
      })
    );
    return NextResponse.json(items);
  } catch (error) {
    captureError(error, { scope: "api.recurring-deductions.GET" });
    return NextResponse.json({ error: "Failed to fetch recurring deductions" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const data = parseOr400(recurringDeductionCreateSchema, await request.json().catch(() => ({})));
  if (data instanceof NextResponse) return data;

  try {
    const item = await withOrg(org.orgId, async (tx) => {
      const driver = await tx.driver.findFirst({
        where: { id: data.driverId, orgId: org.orgId },
        select: { id: true },
      });
      if (!driver) return null;

      const created = await tx.recurringDeduction.create({
        data: {
          orgId: org.orgId,
          driverId: data.driverId,
          description: data.description,
          // P2-3: optional cost-center category (null when omitted).
          category: data.category ?? null,
          flatCents: data.flatCents,
          perMileCents: data.perMileCents,
          // active defaults true (schema).
        },
      });
      await logAction(
        org,
        {
          action: "recurringDeduction.create",
          entityType: "RecurringDeduction",
          entityId: created.id,
          changes: { after: { driverId: created.driverId, category: created.category, flatCents: created.flatCents, perMileCents: created.perMileCents } },
          route: "POST /api/recurring-deductions",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return created;
    });

    if (!item) {
      return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    }
    return NextResponse.json(item, { status: 201 });
  } catch (error) {
    captureError(error, { scope: "api.recurring-deductions.POST" });
    return NextResponse.json({ error: "Failed to create recurring deduction" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "accountant"]);
  if (org instanceof NextResponse) return org;

  const data = parseOr400(recurringDeductionUpdateSchema, await request.json().catch(() => ({})));
  if (data instanceof NextResponse) return data;

  // Build the patch from only the provided fields (undefined = leave untouched).
  // category is nullable: an explicit null clears it back to uncategorized, so we
  // key on `!== undefined` (a null value must still be written, unlike omission).
  const patch: {
    active?: boolean;
    description?: string;
    flatCents?: number;
    perMileCents?: number;
    category?: string | null;
  } = {};
  if (data.active !== undefined) patch.active = data.active;
  if (data.description !== undefined) patch.description = data.description;
  if (data.flatCents !== undefined) patch.flatCents = data.flatCents;
  if (data.perMileCents !== undefined) patch.perMileCents = data.perMileCents;
  if (data.category !== undefined) patch.category = data.category;

  try {
    const result = await withOrg(org.orgId, async (tx) => {
      const upd = await tx.recurringDeduction.updateMany({
        where: { id: data.id, orgId: org.orgId },
        data: patch,
      });
      if (upd.count === 0) return { status: "notfound" as const };
      await logAction(
        org,
        {
          action: "recurringDeduction.update",
          entityType: "RecurringDeduction",
          entityId: data.id,
          changes: { after: patch },
          route: "PATCH /api/recurring-deductions",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      );
      return { status: "ok" as const };
    });

    if (result.status === "notfound") {
      return NextResponse.json({ error: "Recurring deduction not found" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, { scope: "api.recurring-deductions.PATCH" });
    return NextResponse.json({ error: "Failed to update recurring deduction" }, { status: 500 });
  }
}
