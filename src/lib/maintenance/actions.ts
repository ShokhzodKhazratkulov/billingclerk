/**
 * Which work-order actions a drawer may DRAW for (status, role) — a MIRROR
 * of the writer's transition table (vocabulary.ts) and the status route's
 * body-dependent role gate; never the enforcement (C-2). A disabled button
 * carries the reason so the operator learns the rule instead of a dead
 * click (C-18). ZERO-SERVER-IMPORT.
 */
import { canManageMaintenance, canVoidOrReopenWorkOrder } from "./permissions";
import { WORK_ORDER_ACTIONS, nextWorkOrderStatus, type WorkOrderAction, type WorkOrderStatus } from "./vocabulary";

export interface WorkOrderActionState { key: WorkOrderAction; enabled: boolean; reason: string | null }

const ADMIN_ONLY: ReadonlySet<WorkOrderAction> = new Set(["void", "reopen"]);

export function availableWorkOrderActions(input: { status: WorkOrderStatus; role: string | undefined }): WorkOrderActionState[] {
  return WORK_ORDER_ACTIONS.map((key) => {
    if (!nextWorkOrderStatus(input.status, key)) return { key, enabled: false, reason: `Not available from ${input.status}` };
    if (ADMIN_ONLY.has(key)) {
      return canVoidOrReopenWorkOrder(input.role)
        ? { key, enabled: true, reason: null }
        : { key, enabled: false, reason: "Admin only" };
    }
    return canManageMaintenance(input.role)
      ? { key, enabled: true, reason: null }
      : { key, enabled: false, reason: "Your role cannot change work orders" };
  });
}

export function actionFor(actions: WorkOrderActionState[], key: WorkOrderAction): WorkOrderActionState {
  return actions.find((a) => a.key === key) ?? { key, enabled: false, reason: "Unknown action" };
}

export const WORK_ORDER_ACTION_LABELS: Readonly<Record<WorkOrderAction, string>> = {
  start: "Start work",
  complete: "Complete",
  reopen: "Reopen",
  void: "Void",
};
