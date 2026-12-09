/**
 * Shared fixtures for the driver-outbox contract suites.
 *
 * Extracted when `driver-outbox-contract.test.ts` crossed the 600-line ceiling.
 * A SPLIT, not a bump: the matrix and the sequencing invariants are separate
 * questions and read better apart, and both need the same intent builders.
 *
 * Test-only, imported by `*.test.ts` and by nothing shipped.
 */
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import type { DriverIntentGates } from './driver-outbox-contract';
import type {
  DriverIntent,
  DriverIntentKind,
  DriverIntentStatus,
} from './driver-outbox-types';

// Exhaustive BY CONSTRUCTION: a `Record<DriverIntentStatus, true>` object
// literal must supply every key the union has and no others — `satisfies`
// applies the same excess/missing property checks a plain assignment would.
// A 7th status added to `OfflineCommandStatus` without a row here is a
// COMPILE error, not a matrix that silently shrinks with every gate green
// (the failure mode a hand-maintained array can't catch).
const STATUS_FLAGS = {
  queued: true,
  syncing: true,
  retryable: true,
  needs_attention: true,
  blocked: true,
  done: true,
} satisfies Record<DriverIntentStatus, true>;
export const ALL_STATUSES: DriverIntentStatus[] = Object.keys(
  STATUS_FLAGS
) as DriverIntentStatus[];
export const ATTENTION_STATUSES: DriverIntentStatus[] = ['needs_attention', 'blocked'];

let sequence = 0;

export function workflowIntent(
  command: DriverWorkflowCommand,
  overrides: Partial<DriverIntent> = {}
): DriverIntent {
  sequence += 1;
  return {
    id: `intent-${sequence}`,
    dedupeKey: `load-1:workflow:${command}`,
    loadId: 'load-1',
    kind: 'workflow',
    payload: {
      kind: 'workflow',
      value: { command, vin: null, vehicleId: null, captureLocation: false, location: null },
    },
    requestId: `ios-workflow-${sequence}`,
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    supersededAt: null,
    createdAt: `2026-08-16T10:00:${String(sequence % 60).padStart(2, '0')}.000Z`,
    updatedAt: '2026-08-16T10:00:00.000Z',
    completedAt: null,
    ...overrides,
  };
}

export function contentIntent(
  kind: Exclude<DriverIntentKind, 'workflow'>,
  overrides: Partial<DriverIntent> = {}
): DriverIntent {
  sequence += 1;
  return {
    ...workflowIntent('acknowledge'),
    id: `content-${sequence}`,
    dedupeKey: `load-1:${kind}:load`,
    kind,
    payload:
      kind === 'cod-report'
        ? {
            kind: 'cod-report',
            value: {
              amountCents: 12_500,
              outcome: 'full',
              collectedOn: '2026-08-16',
              note: null,
              tripScope: null,
            },
          }
        : kind === 'expense-claim'
          ? {
              kind: 'expense-claim',
              value: { category: 'fuel', amountCents: 4_200, incurredOn: '2026-08-16', note: null },
            }
          : kind === 'vehicle-missing'
            ? { kind: 'vehicle-missing', value: { vehicleId: 'vehicle-1', summary: 'Not on the lot' } }
            : { kind: 'delay-report', value: { reason: 'Traffic' } },
    ...overrides,
  };
}

export const NO_GATES: DriverIntentGates = {
  pendingPickupConfirmLoadIds: new Set(),
  pendingDeliveryConfirmLoadIds: new Set(),
};
