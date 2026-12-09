/**
 * The driver's durable-first writes, in one place.
 *
 * Split out of `offline-sync-provider.tsx` when that file reached 597 of this
 * repository's 600-line ceiling. A SPLIT, not a bump — and the seam is a real
 * one: the provider owns the DRAIN (triggers, coalescing, backoff, the merged
 * banner) and this owns the ENQUEUE, which is the half every screen touches.
 *
 * Every function here writes to SQLite and returns; none of them waits on the
 * network. `void syncNow()` starts a pass without blocking the caller, because
 * the caller is a button under a driver's thumb at a gate.
 *
 * ZERO server imports (C-8).
 */
import { useCallback } from 'react';
import { captureWorkflowLocation } from '@/lib/workflow';
import {
  enqueueContentIntent,
  enqueueWorkflowIntent,
} from '@/offline/driver-outbox';
import type {
  CodReportIntentPayload,
  ExpenseClaimIntentPayload,
} from '@/offline/driver-outbox-types';
import type { DriverWorkflowCommand } from '@/domain/types';
import type { SyncTrigger } from '@/offline/sync-trigger';

/**
 * Every pass this module starts is a `store-change`: a durable write just
 * landed and the drain is being asked to notice. It deliberately does NOT force
 * the finance refetch the way a foregrounding or a Sync tap does — a claim the
 * driver has only just filed has changed nothing on the server yet, and when it
 * IS delivered the pass reports `completed > 0` and the money caches are
 * invalidated on that. See `@/offline/sync-trigger`.
 */
const SYNC_TRIGGER: SyncTrigger = 'store-change';

export interface DriverQueueDemo {
  isDemo: boolean;
  /**
   * DEMO ONLY. `app-provider.reportVehicleMissing` writes the exception row the
   * server would have written, so the Simulator matrix can actually render the
   * reported state.
   *
   * It has to be reachable from here or that state is LOST: the screens now
   * queue instead of calling the provider, and in demo the drain is a no-op, so
   * the intent would settle to `done` and the vehicle would fall back to "not
   * inspected yet" — the matrix would walk a report that leaves no trace. This
   * is the same arrangement `inspection/sync.ts` already uses for
   * `onDemoSigned`, and for the same reason.
   */
  recordDemoVehicleMissing: (
    loadId: string,
    vehicleId: string,
    summary: string
  ) => Promise<void>;
}

export function useDriverQueue(
  syncNow: (trigger?: SyncTrigger) => Promise<void>,
  demo: DriverQueueDemo
) {
  /**
   * Durable-first, then drain. The order is the feature.
   *
   * The write completes before the pass is even started, so a driver on a dead
   * radio has already lost nothing by the time this resolves. `void syncNow()`
   * is deliberately not awaited: the caller is a button at a gate, and making it
   * wait on the network would restore exactly the behaviour being replaced.
   */
  const queueWorkflow = useCallback(
    async (
      loadId: string,
      command: DriverWorkflowCommand,
      options?: { vin?: string; vehicleId?: string; captureLocation?: boolean }
    ) => {
      // Captured HERE, where the driver is standing, not at send time. An
      // arrival coordinate taken when the phone finally finds signal describes
      // somewhere they have already left.
      const location = options?.captureLocation
        ? (await captureWorkflowLocation()) ?? null
        : null;
      await enqueueWorkflowIntent({
        loadId,
        payload: {
          command,
          workflowCapability: "driver-workflow-v2",
          vin: options?.vin ?? null,
          vehicleId: options?.vehicleId ?? null,
          captureLocation: options?.captureLocation ?? false,
          location,
        },
      });
      void syncNow(SYNC_TRIGGER);
    },
    [syncNow]
  );

  const queueVehicleMissing = useCallback(
    async (loadId: string, vehicleId: string, summary: string) => {
      // Demo has no server to be durable against, and it DOES have a fixture
      // that must show the report. Queuing here instead would settle to `done`
      // against nothing and leave the car looking uninspected.
      if (demo.isDemo) {
        await demo.recordDemoVehicleMissing(loadId, vehicleId, summary);
        return;
      }
      await enqueueContentIntent({
        loadId,
        kind: 'vehicle-missing',
        // Per VEHICLE: two cars missing off one load are two reports, and
        // re-reporting the same car is one.
        entityKey: vehicleId,
        payload: { kind: 'vehicle-missing', value: { vehicleId, summary } },
      });
      void syncNow(SYNC_TRIGGER);
    },
    [demo, syncNow]
  );

  const queueDelayReport = useCallback(
    async (loadId: string, reason: string | null) => {
      await enqueueContentIntent({
        loadId,
        kind: 'delay-report',
        entityKey: null,
        payload: { kind: 'delay-report', value: { reason } },
      });
      void syncNow(SYNC_TRIGGER);
    },
    [syncNow]
  );

  /**
   * C-5 is enforced by `enqueueContentIntent`, NOT here.
   *
   * It was written here first and moved: a money rule inside a hook is a rule
   * `apps/mobile`'s node-only vitest cannot reach, and this package has already
   * shipped one defect whose guard was unreachable for exactly that reason
   * (C-29, C-32). The outbox is plain async functions, so the throw is asserted
   * directly. The screens still surface it — this rejects before the store
   * opens, and the mutation's `onError` shows the driver why.
   */
  const queueCodReport = useCallback(
    async (
      loadId: string,
      report: Omit<CodReportIntentPayload, 'tripScope'>,
      tripScope: CodReportIntentPayload['tripScope'] = null
    ) => {
      await enqueueContentIntent({
        loadId,
        kind: 'cod-report',
        // ONE attestation per load — `CodCollection` is unique on (orgId,
        // loadId), so an amendment re-states the same subject.
        entityKey: null,
        payload: {
          kind: 'cod-report',
          value: { ...report, tripScope },
        },
      });
      void syncNow(SYNC_TRIGGER);
    },
    [syncNow]
  );

  const queueExpenseClaim = useCallback(
    async (
      loadId: string | null,
      filingKey: string,
      claim: ExpenseClaimIntentPayload
    ) => {
      await enqueueContentIntent({
        loadId,
        kind: 'expense-claim',
        // A claim is NOT a per-load singleton the way a COD attestation is, and
        // it is not identified by its contents either: two $42.00 fuel stops on
        // one day are two claims, and a content-derived key would pay for one.
        // The subject is the filing, and the screen owns its identity.
        entityKey: filingKey,
        payload: { kind: 'expense-claim', value: claim },
      });
      void syncNow(SYNC_TRIGGER);
    },
    [syncNow]
  );

  return {
    queueWorkflow,
    queueVehicleMissing,
    queueDelayReport,
    queueCodReport,
    queueExpenseClaim,
  };
}
