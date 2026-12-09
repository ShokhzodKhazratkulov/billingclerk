import "server-only";
import type { Prisma } from "@prisma/client";
import { logActionCritical } from "@/lib/audit-critical";
import { lockDriversThenOrderLoadTx } from "@/lib/p6/load-update-guard";
import { waivedVehicles } from "@/lib/mobile/inspection-gate";
import { normalizeVin } from "@/lib/p6/vehicle-contract";
import type { MobileContext } from "@/lib/mobile/context";
import { externalInspectionLocationSchema, externalInspectionVehicleIdentitySchema, parseExternalInspectionPolicy, sameVehicleScope, sameVehicleIdentities,
  type ExternalInspectionAttestationInput, type ExternalInspectionReceipt } from "./contract";
import { ExternalInspectionError } from "./policy-server";

export async function recordExternalInspectionAttestation(
  tx: Prisma.TransactionClient, actor: MobileContext,
  input: ExternalInspectionAttestationInput, now = new Date()
): Promise<ExternalInspectionReceipt> {
  if (actor.role !== "driver" || !actor.driverId) {
    throw new ExternalInspectionError(403, "driver_required", "Only the assigned driver can confirm an external inspection.");
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${actor.orgId}), hashtext(${`external-inspection:${input.requestId}`}))`;
  const prior = await tx.externalInspectionAttestation.findUnique({
    where: { orgId_requestId: { orgId: actor.orgId, requestId: input.requestId } },
  });
  if (prior) {
    const priorLocation = externalInspectionLocationSchema.safeParse(prior.location);
    const priorVehicles = externalInspectionVehicleIdentitySchema.array().safeParse(prior.vehicleIdentities);
    const same = prior.actorUserId === actor.userId && prior.driverId === actor.driverId &&
      prior.loadId === input.loadId && prior.providerId === input.providerId &&
      prior.policyVersion === input.policyVersion && prior.response === input.response &&
      prior.reason === input.reason && prior.occurredAt.getTime() === Date.parse(input.occurredAt) &&
      priorLocation.success && JSON.stringify(priorLocation.data) === JSON.stringify(input.location) &&
      priorVehicles.success && sameVehicleIdentities(priorVehicles.data, input.vehicleIdentities) &&
      Array.isArray(prior.vehicleIds) && sameVehicleScope(prior.vehicleIds.filter((id): id is string => typeof id === "string"), input.vehicleIds);
    if (!same) throw new ExternalInspectionError(409, "request_conflict", "This request identity already belongs to a different inspection answer.");
    return { id: prior.id, response: input.response, receivedAt: prior.receivedAt.toISOString(), replayed: true };
  }
  const seed = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId, driverId: actor.driverId },
    select: { id: true, driverId: true, orderId: true },
  });
  if (!seed) throw new ExternalInspectionError(404, "not_found", "This load is no longer assigned to you.");
  await lockDriversThenOrderLoadTx(tx, actor.orgId, [actor.driverId], seed.id, seed.orderId);
  const load = await tx.load.findFirst({
    where: { id: input.loadId, orgId: actor.orgId, driverId: actor.driverId },
    select: {
      id: true, status: true, cargoInspectionPolicy: true, createdAt: true, vin: true,
      assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true, vehicleInfo: true } },
      // prisma-not-ok: explicitly require a non-null waiver; unwaived rows release nothing.
      operationsExceptions: { where: { waivedAt: { not: null } }, select: { vehicleId: true, vehicleVin: true, vehicleLabel: true } },
    },
  });
  if (!load) throw new ExternalInspectionError(409, "assignment_changed", "This load assignment changed. Ask dispatch to review your saved answer.");
  if (load.status !== "Delivered") throw new ExternalInspectionError(409, "delivery_pending", "The delivery has not reached the server yet. This answer will send after delivery.");
  const policy = parseExternalInspectionPolicy(load.cargoInspectionPolicy);
  if (!policy || policy.providerId !== input.providerId || policy.version !== input.policyVersion) {
    throw new ExternalInspectionError(409, "policy_changed", "The inspection application changed. Review this load with dispatch.");
  }
  const waived = waivedVehicles(load.assignedVehicles, load.operationsExceptions);
  const ids = load.assignedVehicles.filter((vehicle) => !waived.has(vehicle.id)).map((vehicle) => vehicle.id);
  const identities = load.assignedVehicles.length ? load.assignedVehicles.filter((vehicle) => !waived.has(vehicle.id))
    .map((vehicle) => ({ id: vehicle.id, vin: vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin) }))
    : [{ id: load.id, vin: normalizeVin(load.vin) }];
  if (!sameVehicleScope(ids, input.vehicleIds) || !sameVehicleIdentities(identities, input.vehicleIdentities) || (load.assignedVehicles.length > 0 && ids.length === 0)) {
    throw new ExternalInspectionError(409, "vehicle_scope_changed", "The vehicles on this load changed. Review which vehicles this answer covers.");
  }
  const occurredAt = new Date(input.occurredAt);
  if (occurredAt < load.createdAt || occurredAt.getTime() > now.getTime() + 5 * 60_000) {
    throw new ExternalInspectionError(422, "invalid_time", "The saved answer time is outside this load's lifetime. Ask dispatch to review it.");
  }
  const row = await tx.externalInspectionAttestation.create({ data: {
    orgId: actor.orgId, loadId: load.id, driverId: actor.driverId, actorUserId: actor.userId,
    requestId: input.requestId, providerId: policy.providerId, policyVersion: policy.version,
    response: input.response, reason: input.reason, occurredAt, receivedAt: now,
    location: input.location, vehicleIds: input.vehicleIds, vehicleIdentities: input.vehicleIdentities,
  } });
  await logActionCritical(actor, {
    action: "cargo-inspection.driver-attestation", entityType: "Load", entityId: load.id,
    changes: { after: { attestationId: row.id, providerId: policy.providerId,
      response: input.response, reason: input.reason, vehicleIds: input.vehicleIds, vehicleIdentities: input.vehicleIdentities,
      occurredAt: input.occurredAt, receivedAt: now.toISOString() } },
  }, tx);
  return { id: row.id, response: input.response, receivedAt: row.receivedAt.toISOString(), replayed: false };
}
