import "server-only";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import type { OrgSession } from "@/lib/require-auth";
import { logActionCritical } from "@/lib/audit-critical";
import { lockDriversThenOrderLoadTx } from "@/lib/p6/load-update-guard";
import { parseExternalInspectionPolicy, sameVehicleScope, sameVehicleIdentities } from "./contract";
import { normalizeVin } from "@/lib/p6/vehicle-contract";
import { ExternalInspectionError } from "./policy-server";
import { externalDocumentReviewInputSchema, type ExternalDocumentReview } from "./evidence";

export async function reviewExternalDocument(tx: Prisma.TransactionClient, actor: OrgSession,
  input: z.infer<typeof externalDocumentReviewInputSchema>, now = new Date()) {
  if (actor.role !== "owner" && actor.role !== "admin") {
    throw new ExternalInspectionError(403, "forbidden", "Only an owner or administrator can verify external inspection documents.");
  }
  const seed = await tx.load.findFirst({ where: { orgId: actor.orgId, id: input.loadId }, select: { id: true, driverId: true, orderId: true } });
  if (!seed) throw new ExternalInspectionError(404, "not_found", "Load not found.");
  await lockDriversThenOrderLoadTx(tx, actor.orgId, [seed.driverId], seed.id, seed.orderId);
  const load = await tx.load.findFirst({ where: { orgId: actor.orgId, id: input.loadId }, select: {
    id: true, cargoInspectionPolicy: true, vin: true,
    assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true } },
  } });
  const policy = parseExternalInspectionPolicy(load?.cargoInspectionPolicy);
  const identities = load?.assignedVehicles.length ? load.assignedVehicles.map((vehicle) => ({ id: vehicle.id, vin: vehicle.normalizedVin ?? normalizeVin(vehicle.rawVin) }))
    : load ? [{ id: load.id, vin: normalizeVin(load.vin) }] : [];
  if (!load || !policy || policy.providerId !== input.providerId ||
      !sameVehicleScope(load.assignedVehicles.map(({ id }) => id), input.vehicleIds) || !sameVehicleIdentities(identities, input.vehicleIdentities)) {
    throw new ExternalInspectionError(409, "scope_changed", "Review the current provider and all vehicles before verifying this document.");
  }
  await tx.$queryRaw`SELECT id FROM "Document" WHERE id = ${input.documentId} AND "orgId" = ${actor.orgId} FOR UPDATE`;
  const document = await tx.document.findFirst({
    where: { id: input.documentId, orgId: actor.orgId, loadId: load.id, kind: "evidence" },
    select: { id: true, key: true, externalInspectionEvidence: true },
  });
  if (!document?.key) throw new ExternalInspectionError(404, "document_missing", "Attach the actual external BOL or POD to this load first.");
  const review: ExternalDocumentReview = {
    version: 1, providerId: policy.providerId, policyVersion: policy.version,
    loadId: load.id, documentId: document.id, vehicleIds: input.vehicleIds,
    vehicleIdentities: input.vehicleIdentities,
    phases: input.phases, codes: input.codes, reviewedAt: now.toISOString(), reviewedById: actor.userId,
  };
  await tx.document.update({ where: { id: document.id }, data: { externalInspectionEvidence: review } });
  await logActionCritical(actor, {
    action: "cargo-inspection.document-review", entityType: "Load", entityId: load.id,
    changes: { before: document.externalInspectionEvidence, after: review, reason: input.reason },
  }, tx);
  return { saved: true, review };
}
