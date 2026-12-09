import "server-only";
import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { logActionCritical } from "@/lib/audit-critical";
import { lockDriversThenOrderLoadTx } from "@/lib/p6/load-update-guard";
import { ACTIVE_WORK_TRIP_STATUSES } from "@/lib/mobile/active-work";
import type { ExternalInspectionPolicyInput } from "./contract";
import { mayConfigureLoadInspection } from "./policy";

export class ExternalInspectionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message); this.name = "ExternalInspectionError";
  }
}

export async function configureInspectionPolicy(
  tx: Prisma.TransactionClient, actor: OrgSession, input: ExternalInspectionPolicyInput,
  now = new Date()
): Promise<{ saved: true }> {
  if (actor.role !== "owner" && actor.role !== "admin") {
    throw new ExternalInspectionError(403, "forbidden", "Only an owner or administrator can change inspection requirements.");
  }
  if (input.scope === "customer") {
    await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${input.customerId} AND "orgId" = ${actor.orgId} FOR UPDATE`;
    const customer = await tx.customer.findFirst({
      where: { orgId: actor.orgId, id: input.customerId },
      select: { id: true, cargoInspectionProviderId: true },
    });
    if (!customer) throw new ExternalInspectionError(404, "not_found", "Customer not found.");
    await tx.customer.update({ where: { id: customer.id }, data: { cargoInspectionProviderId: input.providerId } });
    await logActionCritical(actor, {
      action: "cargo-inspection.customer-policy", entityType: "Customer", entityId: customer.id,
      changes: { before: { providerId: customer.cargoInspectionProviderId }, after: { providerId: input.providerId } },
    }, tx);
    return { saved: true };
  }
  const seed = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId }, select: { id: true, driverId: true, orderId: true },
  });
  if (!seed) throw new ExternalInspectionError(404, "not_found", "Load not found.");
  await lockDriversThenOrderLoadTx(tx, actor.orgId, [seed.driverId], seed.id, seed.orderId);
  const load = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId },
    select: {
      id: true, status: true, cargoInspectionPolicy: true,
      driverWorkflow: { select: { state: true } },
      _count: { select: {
        workflowCommands: true,
        // prisma-not-ok: status is NOT NULL; deliberately ignore voided evidence.
        inspections: { where: { status: { not: "Voided" } } },
        tripLoads: { where: { removedAt: null, trip: { status: { in: [...ACTIVE_WORK_TRIP_STATUSES] } } } },
      } },
    },
  });
  if (!load || !mayConfigureLoadInspection({
    status: load.status, workflowState: load.driverWorkflow?.state ?? null,
    commandCount: load._count.workflowCommands, inspectionCount: load._count.inspections,
    activeTripCount: load._count.tripLoads,
  })) {
    throw new ExternalInspectionError(409, "work_started", "This load already has work or inspection evidence. Keep its current inspection workflow.");
  }
  const policy = input.providerId ? {
    mode: "external", version: 1, providerId: input.providerId,
    requiredPhases: ["Pickup", "Delivery"], source: "load",
    externalReference: input.externalReference, resolvedAt: now.toISOString(),
  } : { mode: "native", version: 1, source: "load", resolvedAt: now.toISOString() };
  await tx.load.update({ where: { id: load.id }, data: { cargoInspectionPolicy: policy } });
  await logActionCritical(actor, {
    action: "cargo-inspection.load-policy", entityType: "Load", entityId: load.id,
    changes: { before: load.cargoInspectionPolicy, after: policy, reason: input.reason },
  }, tx);
  return { saved: true };
}

export async function inspectionPolicySettings(tx: Prisma.TransactionClient, orgId: string) {
  const customers = await tx.customer.findMany({
    where: { orgId }, orderBy: { name: "asc" },
    select: { id: true, name: true, cargoInspectionProviderId: true },
  });
  return { customers };
}
