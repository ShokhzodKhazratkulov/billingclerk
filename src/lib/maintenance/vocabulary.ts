/**
 * Closed vocabularies + limits for work orders (FLT-2′) and preventive
 * maintenance (FLT-4′). Every array MIRRORS a named DB CHECK in
 * prisma/migrations/20260907120000_work_orders/migration.sql (LOCKSTEP,
 * C-24 — maintenance-lockstep.test.ts parses the migration). Widen by
 * DROP + re-ADD in a NEW migration, never by editing here alone.
 *
 * ZERO-SERVER-IMPORT: imports nothing.
 */
export const WORK_ORDER_STATUSES = ["Open", "InProgress", "Completed", "Voided"] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];
export function isWorkOrderStatus(value: string): value is WorkOrderStatus {
  return (WORK_ORDER_STATUSES as readonly string[]).includes(value);
}
export const WORK_ORDER_STATUS_LABELS: Readonly<Record<WorkOrderStatus, string>> = {
  Open: "Open",
  InProgress: "In progress",
  Completed: "Completed",
  Voided: "Voided",
};

export const WORK_ORDER_LINE_KINDS = ["Labor", "Part", "Fee"] as const;
export type WorkOrderLineKind = (typeof WORK_ORDER_LINE_KINDS)[number];

/** Mirrors WorkOrder_text_check / WorkOrderLine_text_check. */
export const WORK_ORDER_TEXT_LIMITS = {
  summary: 200,
  vendorName: 120,
  vendorInvoiceNumber: 60,
  notes: 4000,
  voidReason: 500,
  lineDescription: 200,
} as const;

/** Mirrors WorkOrderLine_quantity_check / WorkOrderLine_unitCents_check. A
 *  quantity is stored in HUNDREDTHS (1.50 h → 150) so labor hours stay
 *  integer; the cap is 1,000,000.00 units, cents are capped at $1,000,000. */
export const MAX_QUANTITY_HUNDREDTHS = 100_000_000;
export const MAX_UNIT_CENTS = 100_000_000;
/** Mirrors WorkOrder_odometer_check / WorkOrder_engineHours_check. */
export const MAX_ODOMETER_MILES = 2_000_000;
export const MAX_ENGINE_HOURS = 200_000;

export const WORK_ORDER_NUMBER_PATTERN = /^WO-\d{5,}$/;
export function formatWorkOrderNumber(sequence: number): string {
  return `WO-${String(sequence).padStart(5, "0")}`;
}

/** The transition table (C-2: the SERVER's, mirrored by the drawer). */
export type WorkOrderAction = "start" | "complete" | "reopen" | "void";
const TRANSITIONS: Readonly<Record<WorkOrderAction, { from: ReadonlyArray<WorkOrderStatus>; to: WorkOrderStatus }>> = {
  start: { from: ["Open"], to: "InProgress" },
  complete: { from: ["Open", "InProgress"], to: "Completed" },
  reopen: { from: ["Completed"], to: "InProgress" },
  void: { from: ["Open", "InProgress"], to: "Voided" },
};
export const WORK_ORDER_ACTIONS = Object.keys(TRANSITIONS) as ReadonlyArray<WorkOrderAction>;
export function nextWorkOrderStatus(from: WorkOrderStatus, action: WorkOrderAction): WorkOrderStatus | null {
  const t = TRANSITIONS[action];
  return t.from.includes(from) ? t.to : null;
}
/** Lines and the header are editable only while the order is live. */
export function workOrderMutable(status: WorkOrderStatus): boolean {
  return status === "Open" || status === "InProgress";
}

// ── Preventive maintenance (FLT-4′) ─────────────────────────────────────────
/** Mirrors MaintenanceSchedule_ranges_check. */
export const MAX_INTERVAL_MILES = 1_000_000;
export const MAX_INTERVAL_DAYS = 3650;
/** Mirrors MaintenanceSchedule_text_check. */
export const SCHEDULE_TEXT_LIMITS = { label: 120, notes: 2000 } as const;
/** The attention window: a schedule is DUE SOON inside this many days or
 *  miles of its next service, OVERDUE past it. Declared once; the strip,
 *  the unit page and the compliance page all read the same derivation. */
export const PM_LEAD_DAYS = 30;
export const PM_LEAD_MILES = 1_000;

export const SCHEDULE_STATES = ["overdue", "due-soon", "ok", "unknown"] as const;
export type ScheduleState = (typeof SCHEDULE_STATES)[number];
export const SCHEDULE_STATE_LABELS: Readonly<Record<ScheduleState, string>> = {
  overdue: "Overdue",
  "due-soon": "Due soon",
  ok: "On schedule",
  unknown: "No baseline",
};
