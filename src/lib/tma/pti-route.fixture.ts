import { vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import type { PtiPolicy } from '../pti-policy-contract';

interface Workflow {
  ptiOperationContext: Prisma.InputJsonValue | null;
  pickupArrivedAt: Date | null;
  inTransitAt: Date | null;
  state?: string;
  completedAt?: Date;
}

/** Database stand-ins; PTI policy, capture and task helpers remain real. */
export function tmaPtiFixture(options: { policy?: PtiPolicy; workflow?: Workflow; truckId?: string; routineReport?: boolean } = {}) {
  let saved: Workflow | null = options.workflow ?? null;
  const truckId = options.truckId ?? null;
  const driver = { truckId, trailerId: null, trailerType: 'CarHauler', truck: truckId ? { unitNumber: 'T-1', status: 'Active', archivedAt: null } : null, trailer: null };
  const workflowRow = () => saved ? { id: 'workflow-1', loadId: 'load-1', ...saved, load: { orderId: 'Fixture load', driverId: 'driver-1', driver } } : null;
  return {
    savedWorkflow: () => saved,
    $executeRaw: vi.fn(async () => 1),
    $queryRaw: vi.fn(async () => [{ id: 'driver-1', truckId, trailerId: null }]),
    orgConfig: { findMany: vi.fn(async () => options.policy ? [{ key: 'pti.policy', value: JSON.stringify(options.policy) }] : []) },
    driver: { findFirst: vi.fn(async () => driver) },
    truck: { findFirst: vi.fn(async () => ({ id: truckId })) },
    trailer: { findFirst: vi.fn(async () => null) },
    ptiDefect: { findFirst: vi.fn(async () => null) },
    ptiInspection: { findFirst: vi.fn(async (args?: { where?: { shiftDate?: unknown } }) => options.routineReport && args?.where?.shiftDate ? { id: 'routine-report', completedAt: new Date(), locationStatus: 'captured', occurrenceKey: null } : null) },
    ptiPolicyException: { findUnique: vi.fn(async () => null) },
    trip: { findMany: vi.fn(async () => []) },
    tripStop: { findMany: vi.fn(async () => []) },
    loadWorkflow: {
      findFirst: vi.fn(async () => workflowRow()),
      findMany: vi.fn(async () => { const row = workflowRow(); return row ? [row] : []; }),
      upsert: vi.fn(async () => { saved ??= { ptiOperationContext: null, pickupArrivedAt: null, inTransitAt: null }; return workflowRow(); }),
      update: vi.fn(async ({ data }: { data: Partial<Workflow> }) => { if (!saved) throw new Error('Missing workflow fixture'); saved = { ...saved, ...data }; return workflowRow(); }),
    },
  };
}
