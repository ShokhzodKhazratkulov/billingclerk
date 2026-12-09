import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "./audit-critical";
import { getPtiSettings, takePtiSettingsLock } from "./pti-settings";
import { lockPtiRig, ptiOccurrenceKey } from "./pti-policy";
import { lockLoadDriverRowsTx } from "./p6/load-update-guard";
import { lockFleetAssetsForAssignment } from "./loads/equipment-assignment";
import { readPtiOperation } from "./pti-operation-context";
import { ptiReportContextSchema } from "./pti-policy-contract";
import { PTI_PAGE_SIZE, readPtiPages } from "./pti-pages";

export const ptiExceptionInputSchema = z.object({
  inspectionId: z.string().min(1).optional(),
  driverId: z.string().min(1).optional(), truckId: z.string().min(1).nullable().optional(), trailerId: z.string().nullable().optional(),
  context: ptiReportContextSchema.optional(), reason: z.string().trim().min(10).max(1000),
}).strict().refine((input) => Boolean(input.inspectionId || (input.driverId && (input.truckId || input.context?.operation))), "Choose a report or assigned driver and rig");

export async function listPtiLocationReviews(orgId: string, tx: Prisma.TransactionClient) {
  const reports = await readPtiPages((afterId) => tx.ptiInspection.findMany({
    // prisma-not-ok: a review needs a real occurrence; explicit OR includes NULL location outcomes.
    where: { orgId, ...(afterId ? { id: { gt: afterId } } : {}), status: "Completed", occurrenceKey: { not: null }, OR: [{ locationStatus: null }, { locationStatus: { not: "captured" } }] },
    select: { id: true, occurrenceKey: true, completedAt: true, driver: { select: { name: true } }, equipmentLabel: true, locationStatus: true },
    orderBy: { id: "asc" }, take: PTI_PAGE_SIZE,
  }));
  const exceptions = await tx.ptiPolicyException.findMany({ where: { orgId, occurrenceKey: { in: reports.flatMap((report) => report.occurrenceKey ? [report.occurrenceKey] : []) } }, select: { occurrenceKey: true } });
  const approved = new Set(exceptions.map((exception) => exception.occurrenceKey));
  return reports.filter((report) => report.occurrenceKey && !approved.has(report.occurrenceKey)).map((report) => ({ id: report.id, driverName: report.driver.name, equipmentLabel: report.equipmentLabel, completedAt: report.completedAt.toISOString(), locationStatus: report.locationStatus }));
}

export async function authorizePtiException(actor: Parameters<typeof logActionCritical>[0], input: z.infer<typeof ptiExceptionInputSchema>, tx: Prisma.TransactionClient) {
  // Discovery cannot authorize: lock the discovered driver, then re-read all authority.
  const discovered = input.inspectionId ? await tx.ptiInspection.findFirst({ where: { id: input.inspectionId, orgId: actor.orgId, status: "Completed" }, select: { driverId: true } }) : null;
  const driverId = discovered?.driverId ?? input.driverId;
  if (!driverId) return null;
  await lockLoadDriverRowsTx(tx, actor.orgId, [driverId]);
  const report = input.inspectionId ? await tx.ptiInspection.findFirst({ where: { id: input.inspectionId, orgId: actor.orgId, driverId, status: "Completed" }, select: { driverId: true, truckId: true, trailerId: true, occurrenceKey: true } }) : null;
  if (input.inspectionId && !report) return null;
  await takePtiSettingsLock(tx, actor.orgId);
  const context = input.context ?? { purpose: "routine" as const };
  const savedOperation = context.operation ? await readPtiOperation(context.operation, actor.orgId, tx) : null;
  const phase = context.purpose === "beforeLoading" || context.purpose === "afterUnloading" ? savedOperation?.context?.[context.purpose] : null;
  if (!report && context.operation && (!phase || phase.driverId !== driverId)) return null;
  const truckId = report ? report.truckId : phase ? phase.truckId : input.truckId ?? null;
  const trailerId = report ? report.trailerId : phase ? phase.trailerId : input.trailerId ?? null;
  const driver = await tx.driver.findFirst({ where: { id: driverId, orgId: actor.orgId }, select: { id: true, truckId: true, trailerId: true } });
  if (!driver) return null;
  if (!report && !phase && (context.purpose !== "routine" || !truckId || driver.truckId !== truckId || driver.trailerId !== trailerId)) return null;
  await lockFleetAssetsForAssignment(tx, actor.orgId, { truckId, trailerId });
  // An exception records missing evidence, never an assertion that an unsafe rig is safe.
  // Historical/retired rigs are valid references here; the work safety gate remains separate.
  const [truck, trailer] = await Promise.all([
    truckId ? tx.truck.findFirst({ where: { id: truckId, orgId: actor.orgId }, select: { id: true } }) : Promise.resolve(true),
    trailerId ? tx.trailer.findFirst({ where: { id: trailerId, orgId: actor.orgId }, select: { id: true } }) : Promise.resolve(true),
  ]);
  if (!truck || !trailer) return null;
  await lockPtiRig(actor.orgId, driverId, { truckId: truckId ?? "", trailerId }, tx);
  const { policy } = await getPtiSettings(tx, actor.orgId);
  const occurrenceKey = report?.occurrenceKey ?? ptiOccurrenceKey(driverId, { truckId: truckId ?? "", trailerId }, policy, phase ? new Date(phase.eventAt) : new Date(), context);
  const existing = await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey } } });
  if (existing) return existing;
  const exception = await tx.ptiPolicyException.create({ data: { orgId: actor.orgId, driverId, truckId, trailerId, occurrenceKey, reason: input.reason, authorizedById: actor.userId } });
  await logActionCritical(actor, { action: "pti.policy.exception.authorized", entityType: "PtiPolicyException", entityId: exception.id, changes: { after: { driverId, truckId, trailerId, occurrenceKey, reason: input.reason, inspectionId: input.inspectionId ?? null } }, route: "POST /api/settings/pti/exceptions" }, tx);
  return exception;
}
