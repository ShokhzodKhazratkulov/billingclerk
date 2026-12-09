import { externalInspectionPendingCount, subscribeExternalInspectionOutbox } from "@/external-inspection/external-inspection-outbox";
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { readStore as readInspectionStore, subscribeOfflineStore } from '@/inspection/store';
import { readDriverOutbox, subscribeDriverOutbox } from '@/offline/driver-outbox-store';
import { isLiveIntent } from '@/offline/driver-outbox-contract';
import { operationsOutboxSummary } from '@/offline/operations-outbox';
import { readTripOutbox, subscribeTripOutbox } from '@/offline/trip-outbox-store';
import { ptiDraftHoldsWork } from '@/pti/pti-draft-lifetime';
import {
  isUnsentPtiCommand,
  readStore as readPtiStore,
  subscribePtiStore,
} from '@/pti/pti-store';
import type { TripOutboxScope } from '@/offline/trip-outbox-types';
import {
  workspaceSwitchBacklogCount,
  type WorkspaceSwitchBacklog,
} from './workspace-switch-contract';

/** Read every durable writer before changing the cookie that scopes its replay. */
export async function readWorkspaceSwitchBacklog(
  scope: TripOutboxScope
): Promise<WorkspaceSwitchBacklog> {
  const [inspection, driver, trip, pti, operations, external] = await Promise.all([
    readInspectionStore(),
    readDriverOutbox(),
    readTripOutbox(scope),
    readPtiStore(),
    operationsOutboxSummary(scope),
    externalInspectionPendingCount(scope),
  ]);
  const inspectionSessions = Object.values(inspection.sessions).filter(
    (session) => session.completedAt === null
  ).length;
  const inspectionCommands = Object.values(inspection.commands).filter(
    (command) => command.status !== 'done' && command.supersededAt === null
  ).length;
  // `cancelled` is terminal, and excluding it is the point (C-72): a command
  // whose draft the launch reconcile retired — its shift day aged out of the
  // server's accepted window, or the server already holds the row — can never
  // be sent again, so counting it as unsent work refused sign-out forever with
  // no action the driver could take to satisfy it.
  const ptiCommands = Object.values(pti.commands).filter((command) =>
    isUnsentPtiCommand(command.status)
  ).length;
  const ptiDrafts = Object.values(pti.drafts).filter(
    (draft) =>
      // `!draft.retiredAt`, not `=== null`: a draft written before retirement
      // existed has no such key at all, and an absent one means NOT retired.
      !draft.retiredAt &&
      (draft.completedAt === null
        ? // An UNSIGNED draft is unsent work only if the driver put something
          // in it. The walk mints an empty draft the moment it opens, and on
          // 2026-09-10 that placeholder alone made the More screen say "Finish
          // syncing before switching." and the exit gate refuse sign-out with
          // "Sync or resolve 1 saved item" — nothing to sync, nothing to
          // resolve (D-2026-0910-4). Emptiness is read from the content, never
          // inferred (C-86).
          ptiDraftHoldsWork(draft)
        : draft.photos.some((photo) => photo.status !== 'done'))
  ).length;

  return {
    inspections: inspectionSessions + inspectionCommands,
    driverCommands: Object.values(driver.intents).filter(isLiveIntent).length,
    tripCommands: Object.values(trip.intents).filter(
      (intent) => intent.supersededAt === null && intent.status !== 'done'
    ).length,
    ptiItems: ptiCommands + ptiDrafts,
    operationsMessages: operations.pending + operations.blocked,
    externalInspections: external,
  };
}

/**
 * The two ways an actor stops owning this device's durable stores.
 *
 * THE DEFECT THIS NAMES (F1). A workspace switch was gated on the backlog below;
 * SIGN-OUT — the twin transition, and the one a driver at the end of a shift
 * actually takes — was not gated at all. `signOut` cleared the query cache and
 * the stored org and left three device-global documents full of queued work for
 * the next person who signed in on the same phone. One assertion, two routes, so
 * a future third route has to name itself here rather than inherit nothing.
 */
export type WorkspaceExit = 'workspace-switch' | 'sign-out';

const EXIT_COPY: Record<WorkspaceExit, string> = {
  'workspace-switch': 'switching workspaces',
  'sign-out': 'signing out',
};

export async function assertWorkspaceExitSafe(
  scope: TripOutboxScope,
  exit: WorkspaceExit
): Promise<void> {
  const count = workspaceSwitchBacklogCount(
    await readWorkspaceSwitchBacklog(scope)
  );
  if (count > 0) {
    throw new Error(
      `Sync or resolve ${count} saved item${count === 1 ? '' : 's'} before ${EXIT_COPY[exit]}.`
    );
  }
}

export function assertWorkspaceSwitchSafe(
  scope: TripOutboxScope
): Promise<void> {
  return assertWorkspaceExitSafe(scope, 'workspace-switch');
}

/** Identical assertion, identical error shape — see `assertWorkspaceExitSafe`. */
export function assertSignOutSafe(scope: TripOutboxScope): Promise<void> {
  return assertWorkspaceExitSafe(scope, 'sign-out');
}

/**
 * The LIVE count `WorkspaceSwitcher`'s caution note reads (`workspace-switch-
 * notice.ts`'s `shouldShowSyncNotice`). The same backlog total
 * `assertWorkspaceSwitchSafe` refuses the switch on — one predicate, read
 * twice, never restated — so the note can never disagree with the refusal
 * about whether there is unsent work.
 *
 * `scope` is the caller's to derive (mirrors `offline-sync-provider.tsx`'s own
 * `tripOutboxScope` memo) — this hook takes no dependency on `app-provider.tsx`
 * so it cannot become a circular import of it.
 */
export function useWorkspaceSwitchUnsentCount(scope: TripOutboxScope | null): number | null {
  const query = useQuery({
    queryKey: ['workspace-switch-backlog', scope?.userId ?? null, scope?.orgId ?? null],
    queryFn: async () =>
      workspaceSwitchBacklogCount(
        await readWorkspaceSwitchBacklog(scope as TripOutboxScope)
      ),
    enabled: scope !== null,
    networkMode: 'always',
    staleTime: Infinity,
  });
  const refetch = query.refetch;

  useEffect(() => {
    const unsubscribes = [
      subscribeOfflineStore(() => void refetch()),
      subscribeDriverOutbox(() => void refetch()),
      subscribeTripOutbox(() => void refetch()),
      subscribePtiStore(() => void refetch()),
      subscribeExternalInspectionOutbox(() => void refetch()),
    ];
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    };
  }, [refetch]);

  // null until the first successful read: the caution must not blink off
  // for a beat and reappear, so an unknown backlog reads as "keep the note".
  return scope ? (query.data ?? null) : 0;
}
