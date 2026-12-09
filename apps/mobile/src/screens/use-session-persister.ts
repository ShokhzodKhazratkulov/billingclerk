import { useCallback, useRef, type MutableRefObject } from 'react';
import { patchSession, type DurableInspectionSession } from '@/inspection/repository';
import { createSessionPersister, type SessionPersister } from '@/inspection/session-persist';

/**
 * The inspection screen's durable-per-keystroke write queue, built once on
 * first use so the queue and its outstanding patches outlive every render
 * (`inspection/session-persist.ts`, D-2026-0909-9). Every function returned is
 * referentially stable: the hydration effect lists `writesOutstanding` as a
 * dependency, and an unstable one would re-run that effect on every render.
 */
export function useSessionPersister(
  sessionRef: MutableRefObject<DurableInspectionSession | null>,
  commitSession: (next: DurableInspectionSession) => void,
  setSignerName: (value: string) => void
) {
  // Re-hydration seeds only what the driver has not typed yet
  // (`inspection/session-hydration.ts`); the ref lets the focus effect read the
  // CURRENT field rather than the render it closed over.
  const hydratedKeyRef = useRef<string | null>(null);
  const signerNameRef = useRef('');
  const updateSignerName = useCallback(
    (value: string) => {
      signerNameRef.current = value;
      setSignerName(value);
    },
    [setSignerName]
  );
  const persisterRef = useRef<SessionPersister<DurableInspectionSession> | null>(null);
  const inFlight = useRef(0);
  const persister = useCallback(() => {
    persisterRef.current ??= createSessionPersister<DurableInspectionSession>({
      read: () => {
        const current = sessionRef.current;
        if (!current) throw new Error('Saved inspection data could not be loaded.');
        return current;
      },
      commit: commitSession,
      save: (pending, patch) => patchSession(pending, patch),
    });
    return persisterRef.current;
  }, [commitSession, sessionRef]);

  const persist = useCallback(
    (patch: Partial<DurableInspectionSession>) => {
      inFlight.current += 1;
      const settle = () => {
        inFlight.current -= 1;
      };
      const write = persister().persist(patch);
      void write.then(settle, settle);
      return write;
    },
    [persister]
  );
  /** Awaited by every other store-touching handler before it reads the session. */
  const settlePersistence = useCallback(() => persister().queue.current, [persister]);
  /** The queue object itself, for hooks that await it by reference. */
  const persistenceQueue = useCallback(() => persister().queue, [persister]);
  /** True while any keystroke's write has not reached the store yet. */
  const writesOutstanding = useCallback(() => inFlight.current > 0, []);

  return {
    persist,
    settlePersistence,
    persistenceQueue,
    writesOutstanding,
    hydratedKeyRef,
    signerNameRef,
    updateSignerName,
  };
}
