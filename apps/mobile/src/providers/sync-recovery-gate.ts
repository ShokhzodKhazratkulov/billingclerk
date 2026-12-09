/**
 * NO DURABLE-STORE WRITE BEFORE THE ACTOR IS BOUND.
 *
 * THE DEFECT (measured on the real-server Simulator walk, 2026-09-09). Every
 * cold start of a signed-in build produced an unhandled promise rejection:
 * `Saved inspection work require an authenticated organization scope.` thrown by
 * `requireActorScope` inside `mutateStore` (`inspection/store.ts`). In dev that
 * is a red box, and it sat over the walk's primary button and swallowed two
 * taps; in production it is silent, and it takes down the ENTIRE sync pass —
 * `runOneShotRecoveries` is awaited BEFORE the per-queue boundaries in
 * `offline-sync-provider.tsx`, so a throw there means no queue drains, no C-4
 * invalidation runs, and the retry timer is never armed.
 *
 * THE RACE. `useActorScopeBinding` binds during the app provider's render, but
 * the first render after bootstrap can have `isReady` true and `needsAuth`
 * false while `profile` is still `fallbackProfile()` — which maps to a NULL
 * scope on purpose (`actor-scope-binding.ts`: binding "signed-out" would give
 * every signed-out render one shared device-global document). The mount effect
 * fires in that window and the recoveries mutate three per-actor stores.
 *
 * THE RULE. The recovery pass is a NO-OP without a bound actor, and it runs the
 * moment one binds. Not a try/catch: swallowing the throw would leave the
 * recoveries silently un-run for the life of the launch, and those are the
 * sweeps that revive a 401-blocked submission and a signed DVIR the server
 * never received.
 *
 * Pure and separate from `sync-recoveries.ts` because that module reaches
 * `expo-image-manipulator` through the 413 heal and therefore cannot be
 * imported by this package's `environment: 'node'` vitest suite at all.
 */

export interface RecoveryActorScope {
  userId: string;
  orgId: string;
}

/**
 * May the one-shot recoveries touch the durable stores yet?
 *
 * A scope with an empty half is treated as absent rather than trusted:
 * `actorScopedKey` would happily build `…::` from it, which is a device-global
 * document wearing a scope — the exact shape `lib/actor-scope.ts` exists to
 * remove.
 */
export function canRunRecoveries(
  scope: RecoveryActorScope | null | undefined
): boolean {
  return Boolean(scope && scope.userId && scope.orgId);
}

/**
 * The dependency the sync pass re-fires on, so a pass skipped for want of a
 * scope is retried the instant one binds — and NOT re-fired for the same actor,
 * which would restart the pass on every render.
 *
 * Null while there is nobody to attribute writes to, which is also the value
 * that means "there is nothing to retry yet".
 */
export function recoveryScopeKey(
  scope: RecoveryActorScope | null | undefined
): string | null {
  return canRunRecoveries(scope) ? `${scope!.orgId}:${scope!.userId}` : null;
}
