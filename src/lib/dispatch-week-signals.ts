import { dayNumberUTC } from "./date-utils";

export interface WeekSignalLoad {
  status: string;
  pickupDate: string | null;
  driverId: string | null;
}

export function weekCardSignals(load: WeekSignalLoad, today: Date) {
  const pickup = load.pickupDate ? new Date(load.pickupDate) : null;
  const overdue = load.status !== "Delivered" && pickup != null && !Number.isNaN(pickup.getTime())
    && dayNumberUTC(pickup) < dayNumberUTC(today);
  return { overdue, unassigned: load.driverId == null };
}

/** Mirrors PUT/PATCH /api/loads (`requireRole([admin, dispatcher, accountant])`; owner bypasses). */
export function canUpdateDispatchLoad(role: string | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher", "accountant"].includes(role);
}

/** Mirrors POST /api/loads (`requireRole([admin, dispatcher])`; owner bypasses). */
export function canCreateDispatchLoad(role: string | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}

/** Mirrors DELETE /api/loads (`requireRole([admin])`; owner bypasses). */
export function canDeleteDispatchLoad(role: string | undefined): boolean {
  return role != null && ["owner", "admin"].includes(role);
}

/** Mirrors the web branch of PATCH /api/tma/delay (owner bypasses). */
export function canManageDispatchDelay(role: string | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}

interface DispatchReassignmentLoad {
  id: string;
  driverId: string | null;
  settledOnSettlementId?: string | null;
  hasSettlementLine?: boolean;
  driverWorkflow?: { state: string } | null;
  order?: {
    _count?: { loads: number };
    vehicles: Array<{ assignedLoadId: string | null }>;
  } | null;
}

/**
 * Client explanation for the same two reassignment rules enforced inside the
 * load-update transaction. Returning copy (instead of a boolean) lets every
 * Dispatch surface tell the operator why the apparent drop/select is locked.
 */
export function dispatchReassignmentBlockReason(
  load: DispatchReassignmentLoad,
  nextDriverId: string | null
): string | null {
  if (load.driverId === nextDriverId) return null;

  const workflowState = load.driverWorkflow?.state ?? null;
  if (workflowState && workflowState !== "Assigned") {
    return "This driver has already started the load. Use the explicit transfer workflow instead of rewriting assignment history.";
  }

  const sharedOrder =
    (load.order?._count?.loads ?? 0) > 1 ||
    Boolean(load.order?.vehicles.some(
      ({ assignedLoadId }) => assignedLoadId != null && assignedLoadId !== load.id
    ));
  if (sharedOrder) {
    return "Driver reassignment is locked because this load shares an order. Resolve the split order before changing its driver.";
  }

  if (load.settledOnSettlementId != null || load.hasSettlementLine === true) {
    return "Driver reassignment is locked because this load is already included in a settlement statement. Void and reissue that statement before changing the driver.";
  }

  return null;
}

/** Backward-compatible name for the week card's inline status control. */
export const canChangeWeekCardStatus = canUpdateDispatchLoad;
