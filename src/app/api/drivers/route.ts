import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400, driverCreateSchema, driverUpdateSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import { logActionCritical } from "@/lib/audit-critical";
import { withOrg } from "@/lib/with-org";
import { parseDateDayStrict } from "@/lib/date-utils";
import { driverAuditSelect, driverAuditSnapshot } from "@/lib/driver-audit";

const parseOptionalDateDay = (value: string | null | undefined) =>
  value ? parseDateDayStrict(value) : null;
import {
  driverEquipmentData,
  fleetAssetAssignmentMessage,
  normalizeDriverEquipmentSelection,
} from "@/lib/driver-equipment";
import {
  lockDriverEquipmentRow,
  lockFleetAssetSelectionsForAssignment,
  lockFleetAssetsForAssignment,
  resolveFleetAssetSelection,
} from "@/lib/loads/equipment-assignment";

// Driver + AuditLog are RLS-governed (P3). Each handler runs its DB work inside
// one withOrg(org.orgId) tx so every query carries the matching GUC, and the
// critical audit write shares that tx, so history loss aborts the mutation.

/**
 * hireDate crosses from validated wire strings to Date here. Empty values
 * clear the field; malformed non-empty values were already 400ed by the
 * shared schema, so this conversion never silently drops bad input.
 */
export async function GET() {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const drivers = await withOrg(org.orgId, (tx) =>
      tx.driver.findMany({
        where: { orgId: org.orgId },
        orderBy: { name: "asc" },
        include: {
          truck: { select: { id: true, unitNumber: true, status: true, archivedAt: true } },
          trailer: {
            select: {
              id: true,
              unitNumber: true,
              status: true,
              archivedAt: true,
              trailerType: true,
              nominalVehicleCapacity: true,
              enclosed: true,
            },
          },
        },
      })
    );
    return NextResponse.json(drivers, {
      headers: {
        "Cache-Control": "private, no-cache, must-revalidate",
      },
    });
  } catch (error) {
    captureError(error, { scope: "api.drivers.GET" });
    return NextResponse.json({ error: "Failed to fetch drivers" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const data = parseOr400(driverCreateSchema, await request.json());
    if (data instanceof NextResponse) return data;
    const selection = normalizeDriverEquipmentSelection(data);
    const result = await withOrg(org.orgId, async (tx) => {
      await lockFleetAssetsForAssignment(tx, org.orgId, selection);
      const resolved = await resolveFleetAssetSelection(tx, org.orgId, selection);
      if (resolved.issue) return { equipmentIssue: resolved.issue } as const;
      const created = await tx.driver.create({
        data: {
          orgId: org.orgId,
          name: data.name,
          phone: data.phone ?? null,
          email: data.email || null,
          licenseNumber: data.licenseNumber ?? null,
          ...driverEquipmentData(resolved.assets),
          type: data.type || "Company Driver",
          marginPercent: data.marginPercent ?? 0,
          // P-DASH.0: target cars/week (nullable). The create route maps fields
          // explicitly (doesn't spread), so this must be listed or it silently
          // won't persist on create — the update route spreads updateData so it's
          // covered there.
          weeklyCarCapacity: data.weeklyCarCapacity ?? null,
          status: data.status || "Active",
          // Phase D profile fields. Same explicit-map caveat as above: POST maps
          // fields one-by-one, so each new field must be listed or it silently
          // won't persist on create. Validated date-days become Date values.
          address: data.address ?? null,
          notes: data.notes ?? null,
          operableOnly: data.operableOnly ?? false,
          fuelChargebackDefault: data.fuelChargebackDefault ?? false,
          hireDate: parseOptionalDateDay(data.hireDate),
        },
        include: {
          truck: { select: { id: true, unitNumber: true, status: true, archivedAt: true } },
          trailer: {
            select: {
              id: true,
              unitNumber: true,
              status: true,
              archivedAt: true,
              trailerType: true,
              nominalVehicleCapacity: true,
              enclosed: true,
            },
          },
        },
      });
      await logActionCritical(org, {
        action: "driver.create",
        entityType: "Driver",
        entityId: created.id,
        route: "POST /api/drivers",
        changes: {
          before: null,
          after: driverAuditSnapshot(created),
        },
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { driver: created } as const;
    });
    if ("equipmentIssue" in result && result.equipmentIssue) {
      const response = fleetAssetAssignmentMessage(result.equipmentIssue);
      return NextResponse.json({ error: response.error }, { status: response.status });
    }
    return NextResponse.json(result.driver);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "That truck or trailer is already linked to another active driver." },
        { status: 409 }
      );
    }
    if (isFkViolation(error)) {
      return NextResponse.json(
        { error: "The selected driver equipment no longer exists." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.drivers.POST" });
    return NextResponse.json({ error: "Failed to create driver" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(driverUpdateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const {
      id,
      hireDate,
      truckId,
      trailerId,
      truckNumber: _truckNumber,
      trailerType: _trailerType,
      unitCount: _unitCount,
      ...rest
    } = parsed;
    void _truckNumber;
    void _trailerType;
    void _unitCount;
    const selection = normalizeDriverEquipmentSelection({ truckId, trailerId });
    // The date-day fields arrive as "YYYY-MM-DD" strings; Prisma needs Date. Only
    // fold them into the patch when the client actually sent the key (undefined =
    // untouched, stays out of the patch; explicit null/"" = clear the field).
    const baseUpdateData: Record<string, unknown> = { ...rest };
    if (hireDate !== undefined) baseUpdateData.hireDate = parseOptionalDateDay(hireDate);
    // updateMany scoped by orgId so a caller can never mutate another org's
    // driver (count===0 → not found / not theirs). RLS is the DB-level backstop.
    const result = await withOrg(org.orgId, async (tx) => {
      const locked = await lockDriverEquipmentRow(tx, org.orgId, id);
      if (!locked) return { driver: null } as const;
      const before = await tx.driver.findFirst({
        where: { id, orgId: org.orgId },
        select: driverAuditSelect,
      });
      if (!before) return { driver: null } as const;
      await lockFleetAssetSelectionsForAssignment(tx, org.orgId, [locked, selection]);
      const resolved = await resolveFleetAssetSelection(tx, org.orgId, selection);
      if (resolved.issue) return { equipmentIssue: resolved.issue } as const;
      const updateData = {
        ...baseUpdateData,
        ...driverEquipmentData(resolved.assets),
      };
      const result = await tx.driver.updateMany({
        where: { id, orgId: org.orgId },
        data: updateData,
      });
      if (result.count === 0) return { driver: null } as const;
      const updated = await tx.driver.findFirst({
        where: { id, orgId: org.orgId },
        include: {
          truck: { select: { id: true, unitNumber: true, status: true, archivedAt: true } },
          trailer: {
            select: {
              id: true,
              unitNumber: true,
              status: true,
              archivedAt: true,
              trailerType: true,
              nominalVehicleCapacity: true,
              enclosed: true,
            },
          },
        },
      });
      if (!updated) return { driver: null } as const;
      await logActionCritical(org, {
        action: "driver.update",
        entityType: "Driver",
        entityId: id,
        route: "PUT /api/drivers",
        changes: {
          before: driverAuditSnapshot(before),
          after: driverAuditSnapshot(updated),
        },
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { driver: updated } as const;
    });
    if ("equipmentIssue" in result && result.equipmentIssue) {
      const response = fleetAssetAssignmentMessage(result.equipmentIssue);
      return NextResponse.json({ error: response.error }, { status: response.status });
    }
    if (result.driver === null) return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    return NextResponse.json(result.driver);
  } catch (error) {
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        { error: "That truck or trailer is already linked to another active driver." },
        { status: 409 }
      );
    }
    if (isFkViolation(error)) {
      return NextResponse.json(
        { error: "The selected driver equipment no longer exists." },
        { status: 409 }
      );
    }
    captureError(error, { scope: "api.drivers.PUT" });
    return NextResponse.json({ error: "Failed to update driver" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) throw new Error("ID required");

    // deleteMany scoped by orgId → you can't delete another org's driver.
    const count = await withOrg(org.orgId, async (tx) => {
      const locked = await lockDriverEquipmentRow(tx, org.orgId, id);
      if (!locked) return 0;
      const before = await tx.driver.findFirst({
        where: { id, orgId: org.orgId },
        select: driverAuditSelect,
      });
      if (!before) return 0;
      const result = await tx.driver.deleteMany({ where: { id, orgId: org.orgId } });
      if (result.count > 0) {
        await logActionCritical(org, {
          action: "driver.delete",
          entityType: "Driver",
          entityId: id,
          route: "DELETE /api/drivers",
          changes: {
            before: driverAuditSnapshot(before),
            after: null,
          },
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        }, tx);
      }
      return result.count;
    });
    if (count === 0) return NextResponse.json({ error: "Driver not found" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    // FK RESTRICT (P2003): the driver has load, settlement, compliance-document,
    // claim, roadside-inspection and/or accident history (SAF-5/SAF-6). That
    // history is payroll/retention truth — refuse loudly with
    // the actual remedy, don't bury it in a generic 500.
    // Shape-robust: prod (Neon + pg adapter) can surface this unmapped as raw
    // SQLSTATE 23503/23001 or even a code-less wrapped RESTRICT message instead
    // of Prisma P2003 — measured on PostgreSQL 18 through the Prisma adapter.
    if (isFkViolation(error)) {
      return NextResponse.json(
        {
          error:
            "This driver has load, settlement, compliance-document, claim, roadside-inspection or accident history and can't be deleted. Set them Inactive instead.",
        },
        { status: 409 }
      );
    }
    // Only DELETE was missing this capture — a prod 500 here was invisible
    // (no Sentry event, no stderr), which hid a live failure during smoke.
    captureError(error, { scope: "api.drivers.DELETE" });
    return NextResponse.json({ error: "Failed to delete driver" }, { status: 500 });
  }
}
