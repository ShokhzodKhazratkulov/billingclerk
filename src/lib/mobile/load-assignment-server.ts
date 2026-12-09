import "server-only";

import type { Prisma } from "@prisma/client";
import { after } from "next/server";
import { logAction } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import { workflowReassignmentDecision } from "@/lib/mobile/assignment-contract";
import { deliverDriverAssignmentNotification } from "@/lib/mobile/operations-notifications";
import { notifyDriverAssigned } from "@/lib/telegram/notify-driver";

type Db = Prisma.TransactionClient;

interface WorkflowSnapshot {
  id: string;
  state: string;
}

export async function guardLoadWorkflowReassignment(input: {
  actor: OrgSession;
  currentDriverId: string | null;
  nextDriverId: string | null;
  workflow: WorkflowSnapshot | null;
  loadId: string;
  route: string;
  ip?: string;
  userAgent?: string;
  tx: Db;
}) {
  const decision = workflowReassignmentDecision({
    currentDriverId: input.currentDriverId,
    nextDriverId: input.nextDriverId,
    workflowState: input.workflow?.state ?? null,
  });
  if (decision.allowed) return decision;

  await logAction(
    input.actor,
    {
      action: "load.reassign.blocked_workflow_started",
      entityType: "Load",
      entityId: input.loadId,
      changes: {
        attempted: {
          beforeDriverId: input.currentDriverId,
          afterDriverId: input.nextDriverId,
          workflowState: input.workflow?.state ?? null,
        },
      },
      route: input.route,
      ip: input.ip,
      userAgent: input.userAgent,
    },
    input.tx
  );
  return decision;
}

export async function reconcileAssignedWorkflow(input: {
  tx: Db;
  orgId: string;
  loadId: string;
  workflow: WorkflowSnapshot | null;
  nextDriverId: string | null;
  shouldReconcile: boolean;
}) {
  if (!input.shouldReconcile || !input.workflow) return;
  const where = {
    id: input.workflow.id,
    orgId: input.orgId,
    loadId: input.loadId,
    state: "Assigned",
  };
  if (input.nextDriverId) {
    await input.tx.loadWorkflow.updateMany({
      where,
      data: { driverId: input.nextDriverId, vehicleId: null },
    });
    return;
  }
  await input.tx.loadWorkflow.deleteMany({ where });
}

export async function notifyNewLoadAssignment(input: {
  orgId: string;
  previousDriverId: string | null;
  load: {
    id: string;
    driverId: string | null;
    loadNumber: string | null;
    vehicleInfo: string | null;
    origin: string;
    destination: string;
    pickupDate: Date | null;
  };
}) {
  const driverId = input.load.driverId;
  if (!driverId || driverId === input.previousDriverId) return;
  // Telegram and native push are independent best-effort channels. Start them
  // together so latency or a stalled retry policy in one provider cannot stop
  // the other provider from receiving the committed assignment event.
  await Promise.all([
    notifyDriverAssigned(input.orgId, driverId, input.load),
    deliverDriverAssignmentNotification({
      orgId: input.orgId,
      driverId,
      loadId: input.load.id,
      loadNumber: input.load.loadNumber,
      origin: input.load.origin,
      destination: input.load.destination,
    }),
  ]);
}

/** Register best-effort provider work with the request lifetime without
 * delaying the committed load response. The fallback keeps direct unit/tool
 * callers functional when there is no Next request context. */
export function scheduleNewLoadAssignmentNotification(
  input: Parameters<typeof notifyNewLoadAssignment>[0]
): void {
  const run = () => notifyNewLoadAssignment(input);
  try {
    after(run);
  } catch {
    void run();
  }
}
