import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "./advisory-lock";
import type { MobileContext } from "./mobile/context";
import { getPtiSettings, takePtiSettingsLock } from "./pti-settings";
import { ptiPolicyPeriod, type PtiPolicy, type PtiReportContext, type PtiOccurrenceView } from "./pti-policy-contract";
import { readPtiOperation } from "./pti-operation-context";
import { lockFleetAssetsForAssignment } from "./loads/equipment-assignment";

type Db = Prisma.TransactionClient;
export interface PtiRig { truckId: string; trailerId: string | null }
export type PtiWorkPhase = "work" | "beforeLoading" | "afterUnloading";
export interface PtiWorkGateInput extends PtiRig {
  phase: PtiWorkPhase;
  operation?: { kind: "load" | "tripStop"; id: string };
  now?: Date;
}
export interface PtiWorkGate {
  allowed: boolean;
  reason: "pti_required" | "pti_location_required" | "pti_equipment_required" | "pti_equipment_unsafe" | null;
  occurrenceKey: string;
  inspectionId: string | null;
  message: string | null;
  phase?: PtiWorkPhase;
  operation?: PtiWorkGateInput["operation"];
}

export function ptiOccurrenceKey(driverId: string, rig: PtiRig, policy: PtiPolicy, at: Date, context: PtiReportContext): string {
  const scope = context.purpose === "routine"
    ? ["routine", ptiPolicyPeriod(policy, at).start]
    : [context.purpose, context.operation?.kind ?? "", context.operation?.id ?? ""];
  return `pti:${createHash("sha256").update(JSON.stringify([driverId, rig.truckId, rig.trailerId, ...scope])).digest("hex")}`;
}

/** All fresh request IDs for one driver/rig serialize, including policy edits. */
export async function lockPtiRig(orgId: string, driverId: string, rig: PtiRig, tx: Db): Promise<void> {
  await takeAdvisoryXactLock(tx, `pti-rig:${orgId}:${driverId}:${rig.truckId}:${rig.trailerId ?? "none"}`);
}

export async function readPtiOccurrence(actor: MobileContext, rig: PtiRig, policy: PtiPolicy, at: Date, context: PtiReportContext, tx: Db): Promise<PtiOccurrenceView> {
  const period = ptiPolicyPeriod(policy, at);
  const occurrenceKey = ptiOccurrenceKey(actor.driverId ?? "", rig, policy, at, context);
  const routine = context.purpose === "routine";
  const report = await tx.ptiInspection.findFirst({
    where: {
      orgId: actor.orgId, driverId: actor.driverId ?? "", truckId: rig.truckId, trailerId: rig.trailerId, status: "Completed",
      ...(routine ? {
        shiftDate: { gte: new Date(`${period.start}T00:00:00.000Z`), lt: new Date(`${period.end}T00:00:00.000Z`) },
        OR: [{ reportPurpose: { in: ["routine", "beforeLoading", "afterUnloading"] } }, { reportPurpose: null }],
      } : { occurrenceKey }),
    },
    select: { id: true, completedAt: true, locationStatus: true, occurrenceKey: true },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
  });
  const locationException = report && report.locationStatus !== "captured"
    ? await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey: report.occurrenceKey ?? occurrenceKey } }, select: { id: true } })
    : null;
  return {
    occurrenceKey, periodStart: period.start, periodEnd: period.end,
    required: policy.requirement === "required" && period.day >= policy.effectiveDate, inspectionId: report?.id ?? null,
    completedAt: report?.completedAt.toISOString() ?? null,
    locationRequired: Boolean(report && report.locationStatus !== "captured" && !locationException),
  };
}

/** Caller already owns its load/trip transaction and assignment locks. */
export async function getPtiWorkGate(actor: MobileContext, input: PtiWorkGateInput, tx: Db): Promise<PtiWorkGate> {
  await takePtiSettingsLock(tx, actor.orgId);
  const { policy } = await getPtiSettings(tx, actor.orgId);
  const success: PtiWorkGate = { allowed: true, reason: null, occurrenceKey: "", inspectionId: null, message: null };
  const routineRequired = policy.requirement === "required" && ptiPolicyPeriod(policy, input.now ?? new Date()).day >= policy.effectiveDate;
  const operation = input.phase !== "work" && input.operation ? await readPtiOperation(input.operation, actor.orgId, tx) : null;
  const event = input.phase !== "work" ? operation?.context?.[input.phase] : null;
  if (input.phase === "beforeLoading" && routineRequired && policy.beforeLoading && !event) return { ...success, allowed: false, reason: "pti_required", phase: input.phase, operation: input.operation, message: "Open this pickup in the Haulspan mobile app to record arrival and complete its required rig inspection." };
  let eventRequired = Boolean(event?.required);
  if (eventRequired && event && input.operation && input.phase !== "work") {
    const key = ptiOccurrenceKey(event.driverId, { truckId: event.truckId ?? "", trailerId: event.trailerId }, policy, new Date(event.eventAt), { purpose: input.phase, operation: input.operation });
    if (await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey: key } }, select: { id: true } })) eventRequired = false;
  }
  if (!routineRequired && !eventRequired) return success;
  if (!actor.driverId) return { ...success, allowed: false, reason: "pti_equipment_required", message: "An assigned driver and rig are required for this carrier's inspection policy." };
  await lockPtiRig(actor.orgId, actor.driverId, input, tx);
  const contexts: PtiReportContext[] = routineRequired ? [{ purpose: "routine" }] : [];
  if (input.phase !== "work" && eventRequired && event) {
    if (!input.operation) return { ...success, allowed: false, reason: "pti_required", message: "Select the loading or unloading operation for this inspection." };
    if (event.driverId !== actor.driverId || event.truckId !== input.truckId || event.trailerId !== input.trailerId) return { ...success, allowed: false, reason: "pti_equipment_required", phase: input.phase, operation: input.operation, message: "This inspection belongs to the original driver and rig. Dispatch must resolve its assignment or authorize an exception." };
    contexts.push({ purpose: input.phase, operation: input.operation });
  }
  for (const context of contexts) {
    const occurrence = await readPtiOccurrence(actor, input, policy, input.now ?? new Date(), context, tx);
    const exception = await tx.ptiPolicyException.findUnique({ where: { orgId_occurrenceKey: { orgId: actor.orgId, occurrenceKey: occurrence.occurrenceKey } }, select: { id: true } });
    if (exception) continue;
    if (!occurrence.inspectionId || occurrence.locationRequired) {
      const reason = occurrence.inspectionId ? "pti_location_required" : "pti_required";
      return {
        allowed: false, reason, occurrenceKey: occurrence.occurrenceKey, inspectionId: occurrence.inspectionId,
        phase: context.purpose === "routine" ? "work" : input.phase, operation: context.operation,
        message: reason === "pti_location_required"
          ? "The rig inspection is saved. Dispatch must review its missing or inaccurate location before closing this work."
          : context.purpose === "routine" ? "Complete the required rig inspection before continuing." : `Complete the rig inspection ${context.purpose === "beforeLoading" ? "for this loading operation" : "after this unloading operation"}.`,
      };
    }
  }
  return success;
}

/** Resolve the exact work rig; optional policy never invents a new assignment gate. */
export async function getPtiTransitionGate(actor: MobileContext, input: { phase: PtiWorkPhase; operation?: PtiWorkGateInput["operation"]; tripId?: string; now?: Date }, tx: Db): Promise<PtiWorkGate> {
  await takePtiSettingsLock(tx, actor.orgId);
  const { policy } = await getPtiSettings(tx, actor.orgId);
  const optional = policy.requirement === "optional" || ptiPolicyPeriod(policy, input.now ?? new Date()).day < policy.effectiveDate;
  if (input.phase !== "work" && input.operation) {
    const saved = await readPtiOperation(input.operation, actor.orgId, tx);
    const phase = saved?.context?.[input.phase];
    if (phase?.required) {
      const { assignedPtiEquipment } = await import("./pti-equipment");
      const { getPtiOperationTasks } = await import("./pti-operation-tasks");
      const originalActor = { ...actor, driverId: phase.driverId };
      const pending = (await getPtiOperationTasks(originalActor, await assignedPtiEquipment(originalActor, tx), policy, tx)).find((task) => task.purpose === input.phase && task.operation.kind === input.operation?.kind && task.operation.id === input.operation.id);
      if (pending) {
        const office = pending.officeExceptionRequired || phase.driverId !== actor.driverId;
        return { allowed: false, reason: office ? "pti_equipment_required" : pending.locationRequired ? "pti_location_required" : "pti_required", occurrenceKey: pending.occurrenceKey, inspectionId: pending.inspectionId, phase: input.phase, operation: pending.operation, message: office ? "This operation still needs its original driver's rig inspection. Ask dispatch to resolve the assignment or authorize an inspection exception." : pending.locationRequired ? "The original rig report is saved. Dispatch must authorize its location exception." : "Complete the required rig inspection for this operation before continuing." };
      }
    }
  }
  if (input.phase !== "afterUnloading") {
    const { assignedPtiEquipment } = await import("./pti-equipment");
    const { getPtiOperationTasks } = await import("./pti-operation-tasks");
    const pending = (await getPtiOperationTasks(actor, await assignedPtiEquipment(actor, tx), policy, tx)).find((task) => task.purpose === "afterUnloading");
    if (pending) return { allowed: false, reason: pending.officeExceptionRequired ? "pti_equipment_required" : pending.locationRequired ? "pti_location_required" : "pti_required", occurrenceKey: pending.occurrenceKey, inspectionId: pending.inspectionId, phase: "afterUnloading", operation: pending.operation, message: `The unloading at ${pending.label} is recorded. Complete its original rig inspection or ask dispatch for an exception before starting the next operation.` };
  }
  let rig: { truckId: string | null; trailerId: string | null } | null = null;
  if (input.tripId) rig = await tx.trip.findFirst({ where: { id: input.tripId, orgId: actor.orgId, driverId: actor.driverId }, select: { truckId: true, trailerId: true } });
  else rig = await tx.driver.findFirst({ where: { id: actor.driverId ?? "", orgId: actor.orgId }, select: { truckId: true, trailerId: true } });
  if (!rig?.truckId) return optional
    ? { allowed: true, reason: null, occurrenceKey: "", inspectionId: null, message: null }
    : { allowed: false, reason: "pti_equipment_required", occurrenceKey: "", inspectionId: null, message: "Dispatch must assign a rig before the required inspection can be completed." };
  await lockFleetAssetsForAssignment(tx, actor.orgId, rig);
  const [truck, trailer] = await Promise.all([
    tx.truck.findFirst({ where: { id: rig.truckId, orgId: actor.orgId, status: "Active", archivedAt: null }, select: { id: true } }),
    rig.trailerId ? tx.trailer.findFirst({ where: { id: rig.trailerId, orgId: actor.orgId, status: "Active", archivedAt: null }, select: { id: true } }) : Promise.resolve(true),
  ]);
  if (!truck || !trailer) return { allowed: false, reason: "pti_equipment_unsafe", occurrenceKey: "", inspectionId: null, message: "The assigned rig is unavailable or out of service. Contact dispatch." };
  const groundingDefect = await tx.ptiDefect.findFirst({ where: { orgId: actor.orgId, severity: "OutOfService", status: "Open", inspection: { status: "Completed", OR: [{ truckId: rig.truckId }, ...(rig.trailerId ? [{ trailerId: rig.trailerId }] : [])] } }, select: { id: true } });
  if (groundingDefect) return { allowed: false, reason: "pti_equipment_unsafe", occurrenceKey: "", inspectionId: null, message: "An out-of-service defect still needs an authorized repair certification." };
  return getPtiWorkGate(actor, { ...input, truckId: rig.truckId, trailerId: rig.trailerId }, tx);
}

/** Event scope is authoritative; an arbitrary load/stop ID cannot satisfy it. */
export async function validPtiOperation(actor: MobileContext, rig: PtiRig, context: PtiReportContext, tx: Db, completedAt = new Date()): Promise<boolean> {
  const operation = context.operation;
  if (!operation) return context.purpose !== "beforeLoading" && context.purpose !== "afterUnloading";
  if (context.purpose !== "beforeLoading" && context.purpose !== "afterUnloading") return false;
  const saved = await readPtiOperation(operation, actor.orgId, tx);
  const phase = saved?.context?.[context.purpose];
  if (!phase || phase.driverId !== actor.driverId || phase.truckId !== rig.truckId || phase.trailerId !== rig.trailerId || completedAt < new Date(phase.eventAt)) return false;
  return context.purpose !== "beforeLoading" || !saved?.pickedUpAt || completedAt <= saved.pickedUpAt;
}
