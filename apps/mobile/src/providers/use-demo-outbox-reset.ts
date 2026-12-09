/**
 * Aligns EVERY durable driver store's lifetime to the demo fixture state they
 * dedupe against.
 *
 * `app-provider.tsx`'s `demoLoadOverrides` is plain React state, so it always
 * starts empty on a fresh mount — that IS the demo's "reset to the fixture
 * baseline." The stores are not: the driver outbox, the inspection session
 * store, the PTI store, the trip outbox and the operations outbox are all
 * SQLite documents that outlive the process. A workflow command completed in a
 * PRIOR demo session leaves a `done` tombstone that `ensureIntent`
 * (`driver-outbox.ts`) finds forever, so the identical tap after the fixture
 * reset — e.g. tapping "Arrived" again once the load looks pre-arrival — is
 * silently absorbed as a no-op with no rendered refusal (C-48: a durable
 * dedupe marker whose lifetime exceeds the state it guards).
 *
 * WHY IT IS NOT ONE STORE. Until 2026-09-08 this purged the driver outbox
 * alone, and the inspection store — the one holding the SIGNATURES — survived.
 * The measured consequence: a relaunch left a pending `confirm-*-inspection`
 * whose `sign-inspection` sibling was already a `done` tombstone, so
 * `inspection/sync.ts`'s demo branch never re-fired `onDemoSigned`, the fixture
 * load had zero signatures again, and `demoWorkflowRefusal` answered
 * `inspection_missing` forever. The chained confirm behind it was then refused
 * from BEHIND (`invalid_state` → `needs_attention`) and the load was wedged
 * with no path forward — smoke findings 15 and 20. Half a reset is not a reset.
 *
 * WHY IT WATCHES THE ACTOR SCOPE. Every one of these documents is keyed by the
 * signed-in actor (`lib/actor-scope.ts`), and in demo that actor is
 * `demo-<role>` — it CHANGES when the tester switches roles on the More tab.
 * A mount-only purge therefore cleared the document belonging to whichever role
 * the build started in (`owner`) and never touched the driver's, which is the
 * one the driver journey writes. The effect re-runs whenever the bound scope
 * changes, which is the same moment the role's fixture view resets.
 *
 * Each purge gates on `isDemo` itself and is unreachable for a real session
 * (see each store's own test); this hook only ever hands them the value it is
 * given. They are awaited INDEPENDENTLY: a store that refuses (an unbound
 * actor scope throws by design) must not cancel the four that would have
 * succeeded.
 */
import { useEffect, useRef } from 'react';
import { currentActorScope } from '@/lib/actor-scope';
import { purgeDemoDriverOutbox } from '@/offline/driver-outbox';
import { purgeDemoOperationsOutbox } from '@/offline/operations-outbox';
import { purgeDemoTripOutbox } from '@/offline/trip-outbox';
import { purgeDemoInspectionStore } from '@/inspection/store';
import { purgeDemoPtiDrafts } from '@/pti/pti-store';

/** Every durable driver store, in one place, so adding a sixth is a change
 *  here rather than a fixture reset that quietly covers four fifths of the
 *  state. */
const DEMO_PURGES: readonly ((isDemo: boolean) => Promise<number>)[] = [
  purgeDemoDriverOutbox,
  purgeDemoInspectionStore,
  purgeDemoPtiDrafts,
  purgeDemoTripOutbox,
  purgeDemoOperationsOutbox,
];

export async function purgeDemoDurableStores(isDemo: boolean): Promise<void> {
  await Promise.all(
    DEMO_PURGES.map((purge) =>
      // Settled independently: one store's refusal is not the other four's.
      purge(isDemo).catch(() => 0)
    )
  );
}

export function useDemoOutboxReset(isDemo: boolean): void {
  // The scope key already purged for, so the effect below is idempotent across
  // the renders React runs between two role switches.
  const purgedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!isDemo) return;
    // Read INSIDE the effect: `app-provider.tsx` binds the scope during render,
    // AFTER this hook's own call site, so during the first render there is
    // nothing bound yet — by the time effects run there is.
    const scope = currentActorScope();
    const key = scope ? `${scope.orgId}:${scope.userId}` : null;
    if (key === null || purgedFor.current === key) return;
    purgedFor.current = key;
    void purgeDemoDurableStores(isDemo);
  });
}
