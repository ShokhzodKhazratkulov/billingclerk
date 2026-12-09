import "server-only";
import { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";
import { waivedVehicles } from "@/lib/mobile/inspection-gate";
import { normalizeVin } from "@/lib/p6/vehicle-contract";
import { parseExternalInspectionPolicy, externalInspectionResponseSchema, externalInspectionVehicleIdentitySchema, sameVehicleIdentities, type ExternalInspectionTask } from "./contract";
import { reviewedExternalInvoiceCodes } from "./evidence";

/** Delivered loads remain here independently of Today and its active-work window. */
export async function externalInspectionTasks(
  tx: Prisma.TransactionClient, actor: MobileContext, options: { cursor?: string; loadId?: string } = {}
): Promise<{ tasks: ExternalInspectionTask[]; nextCursor: string | null }> {
  const limit = 50;
  const driverFilter = actor.role === "driver"
    ? Prisma.sql`AND l."driverId" = ${actor.driverId}` : Prisma.empty;
  const cursorFilter = options.cursor ? Prisma.sql`AND l.id > ${options.cursor}` : Prisma.empty;
  const loadFilter = options.loadId ? Prisma.sql`AND l.id = ${options.loadId}` : Prisma.empty;
  // Inspect only the latest answer. A later correction from Yes to Not yet must reopen follow-up.
  // Return paginated receipt history too: excluding a Yes in SQL would hide a
  // newly changed vehicle identity before the exact scope check below can run.
  const ids = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT l.id FROM "Load" l
    WHERE l."orgId" = ${actor.orgId} AND l.status = 'Delivered'
      AND l."cargoInspectionPolicy"->>'mode' = 'external'
      ${driverFilter} ${cursorFilter} ${loadFilter}
    ORDER BY l.id ASC LIMIT ${limit + 1}
  `);
  const pageIds = ids.slice(0, limit).map(({ id }) => id);
  if (pageIds.length === 0) return { tasks: [], nextCursor: null };
  const rows = await tx.load.findMany({
    where: { orgId: actor.orgId, id: { in: pageIds }, ...(actor.role === "driver" ? { driverId: actor.driverId } : {}) },
    orderBy: { id: "asc" },
    select: {
      id: true, driverId: true, loadNumber: true, customerName: true, deliveryDate: true, vehicleCount: true, vin: true,
      cargoInspectionPolicy: true, driver: { select: { name: true } },
      assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true, vehicleInfo: true } },
      // prisma-not-ok: only explicit, non-null office waivers reduce the manifest.
      operationsExceptions: { where: { waivedAt: { not: null } }, select: { vehicleId: true, vehicleVin: true, vehicleLabel: true } },
      externalInspectionAttestations: { orderBy: [{ receivedAt: "desc" }, { id: "desc" }], take: 1 },
      documents: { where: { kind: "evidence" }, select: { id: true, kind: true, externalInspectionEvidence: true } },
    },
  });
  const tasks: ExternalInspectionTask[] = [];
  for (const row of rows) {
    const policy = parseExternalInspectionPolicy(row.cargoInspectionPolicy);
    if (!policy) continue;
    const waived = waivedVehicles(row.assignedVehicles, row.operationsExceptions);
    const vehicleIds = row.assignedVehicles.filter((vehicle) => !waived.has(vehicle.id)).map((vehicle) => vehicle.id);
    const documentVehicleIds = row.assignedVehicles.map((vehicle) => vehicle.id);
    const documentVehicleIdentities = row.assignedVehicles.length ? row.assignedVehicles.map((vehicle) => ({ id: vehicle.id, vin: vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin) }))
      : [{ id: row.id, vin: normalizeVin(row.vin) }];
    const vehicleIdentities = row.assignedVehicles.length ? documentVehicleIdentities.filter((vehicle) => vehicleIds.includes(vehicle.id)) : documentVehicleIdentities;
    const latest = row.externalInspectionAttestations[0];
    const response = externalInspectionResponseSchema.safeParse(latest?.response);
    const priorIdentities = externalInspectionVehicleIdentitySchema.array().safeParse(latest?.vehicleIdentities);
    tasks.push({
      loadId: row.id, loadNumber: row.loadNumber, customerName: row.customerName,
      driverName: row.driver?.name ?? null, deliveredAt: row.deliveryDate?.toISOString() ?? null,
      policy, vehicleIds, vehicleIdentities, documentVehicleIds, documentVehicleIdentities,
      vehicleCount: row.assignedVehicles.length ? vehicleIds.length : row.vehicleCount,
      latest: latest && latest.driverId === row.driverId && latest.providerId === policy.providerId && latest.policyVersion === policy.version &&
        response.success && priorIdentities.success && sameVehicleIdentities(priorIdentities.data, vehicleIdentities) ? {
        id: latest.id, response: response.data, reason: latest.reason,
        occurredAt: latest.occurredAt.toISOString(), receivedAt: latest.receivedAt.toISOString(),
      } : null,
      documentStatus: reviewedExternalInvoiceCodes({ loadId: row.id, policy, vehicleIds: documentVehicleIds,
        vehicleIdentities: documentVehicleIdentities, documents: row.documents }).length > 0 ? "received" : "awaiting",
    });
  }
  return { tasks, nextCursor: ids.length > limit ? pageIds.at(-1) ?? null : null };
}
