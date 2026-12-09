import "server-only";
import type { Prisma } from "@prisma/client";
import type { MobileContext } from "./mobile/context";
import { logActionCritical } from "./audit-critical";
import { getDocumentUrl, isOrgNamespacedKey } from "./storage";

export async function readPtiReport(actor: MobileContext, inspectionId: string, tx: Prisma.TransactionClient) {
  const row = await tx.ptiInspection.findFirst({
    where: { id: inspectionId, orgId: actor.orgId, driverId: actor.driverId ?? "" },
    include: { driver: { select: { name: true } }, items: { orderBy: [{ sectionKey: "asc" }, { itemKey: "asc" }] }, photos: { orderBy: { createdAt: "asc" } }, template: { select: { sections: true } } },
  });
  if (!row) return null;
  const locationException = row.occurrenceKey ? await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey: row.occurrenceKey } }, select: { reason: true, createdAt: true } }) : null;
  const url = (key: string | null) => key && isOrgNamespacedKey(key, actor.orgId, "pti") ? getDocumentUrl(key, 300) : Promise.resolve(null);
  return {
    id: row.id, driverName: row.driver.name, equipmentLabel: row.equipmentLabel, type: row.type,
    shiftDate: row.shiftDate.toISOString().slice(0, 10), timeZone: row.policyTimeZone,
    startedAt: row.startedAt.toISOString(), completedAt: row.completedAt.toISOString(),
    clientSignedAt: row.clientSignedAt?.toISOString() ?? null, receivedAt: row.receivedAt.toISOString(),
    status: row.status, safeToOperate: row.safeToOperate, archivedAt: row.archivedAt?.toISOString() ?? null,
    reportPurpose: row.reportPurpose, lat: row.signedLat, lng: row.signedLng,
    locationStatus: row.locationStatus, locationAccuracy: row.locationAccuracy,
    locationCapturedAt: row.locationCapturedAt?.toISOString() ?? null,
    locationException: locationException ? { reason: locationException.reason, authorizedAt: locationException.createdAt.toISOString() } : null,
    items: row.items.map((item) => ({ sectionKey: item.sectionKey, itemKey: item.itemKey, result: item.result, note: item.note })),
    sections: row.template.sections,
    signatureUrl: await url(row.signatureKey),
    photos: await Promise.all(row.photos.map(async (photo) => ({ id: photo.id, sectionKey: photo.sectionKey, itemKey: photo.itemKey, url: await url(photo.fileKey) }))),
  };
}

export async function archivePtiReport(actor: MobileContext, inspectionId: string, archived: boolean, tx: Prisma.TransactionClient): Promise<boolean> {
  const row = await tx.ptiInspection.findFirst({ where: { id: inspectionId, orgId: actor.orgId, driverId: actor.driverId ?? "" }, select: { id: true, archivedAt: true } });
  if (!row) return false;
  if (Boolean(row.archivedAt) === archived) return true;
  await tx.ptiInspection.update({ where: { id: row.id }, data: { archivedAt: archived ? new Date() : null, archivedById: archived ? actor.userId : null } });
  await logActionCritical(actor, { action: archived ? "pti.archived" : "pti.restored", entityType: "PtiInspection", entityId: row.id, route: "PATCH /api/mobile/v1/pti/reports/[id]", changes: { before: { archived: Boolean(row.archivedAt) }, after: { archived } } }, tx);
  return true;
}
