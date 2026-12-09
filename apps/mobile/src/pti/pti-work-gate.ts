import { mobileRoutes } from '@/navigation/routes';
import type { PtiTodayResponse } from './pti-schemas';

const reasons = new Set(['pti_required', 'pti_location_required', 'pti_equipment_required', 'pti_equipment_unsafe']);
type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RecordValue : null;
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}
function findGate(value: unknown, depth = 0): RecordValue | null {
  const candidate = record(value);
  if (!candidate || depth > 3) return null;
  for (const key of ['pti', 'details', 'body']) {
    const nested = findGate(candidate[key], depth + 1);
    if (nested) return nested;
  }
  return typeof candidate.reason === 'string' && reasons.has(candidate.reason) ? candidate : null;
}

/** Only known refusal fields can select a local route; unknown context opens Today. */
export function ptiWorkGateAction(reason: unknown, detail: unknown, today?: PtiTodayResponse) {
  const gate = findGate(detail) ?? findGate({ reason });
  if (!gate) return null;
  const message = gate.reason === 'pti_location_required'
    ? 'Your report is saved. Dispatch must authorize the location exception before this work can continue. Open the report to review its GPS outcome.'
    : gate.reason === 'pti_equipment_required'
      ? 'Dispatch must assign an active rig. Open Today to review your assignment and available inspections.'
      : gate.reason === 'pti_equipment_unsafe'
        ? 'The assigned rig needs dispatch or repair review. Open Today to review its inspection status before continuing.'
        : 'Complete the required rig inspection, then return here and retry this action.';
  const fallback = { destination: mobileRoutes.today, message } as const;
  if (identifier(gate.inspectionId)) return { ...fallback, destination: { pathname: '/pti/report', params: { id: gate.inspectionId } } as const };
  if (gate.reason !== 'pti_required') return fallback;
  const operation = record(gate.operation);
  const purpose = gate.phase;
  if ((purpose !== 'beforeLoading' && purpose !== 'afterUnloading') || !operation || !identifier(operation.id) || (operation.kind !== 'load' && operation.kind !== 'tripStop')) return fallback;
  // The server's current Today projection proves which assigned rig owns this task.
  const task = today?.operationTasks?.find((row) => row.purpose === purpose && row.operation.kind === operation.kind && row.operation.id === operation.id);
  if (!task?.equipmentId || task.officeExceptionRequired || !today?.equipmentOptions.some((option) => option.id === task.equipmentId)) return fallback;
  return { ...fallback, destination: { pathname: '/pti/[type]', params: { type: purpose === 'afterUnloading' ? 'PostTrip' : 'PreTrip', purpose, operationKind: operation.kind, operationId: operation.id, equipmentId: task.equipmentId } } as const };
}
