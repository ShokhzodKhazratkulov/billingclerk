/**
 * Who the durable stores belong to, decided from the profile the app renders.
 *
 * PURE on purpose. `app-provider.tsx` is a `.tsx` this package's
 * `environment: 'node'` vitest suite never collects, so the decision that
 * actually protects the next driver's data cannot be asserted inside it. The
 * provider does one thing — call `bindActorScope(actorScopeForProfile(profile))`
 * — and every rule about WHICH actor that is lives here, under test.
 */
import { bindActorScope, type ActorScope } from '@/lib/actor-scope';

export interface ActorScopeProfile {
  id: string;
  organizationId: string;
}

/**
 * The signed-in actor, or null when there is nobody to attribute writes to.
 *
 * `fallbackProfile()` (app-context-contract.ts) is what renders before the
 * bootstrap lands and after a sign-out: `id: 'signed-out'`, `organizationId: ''`.
 * Binding THAT would give every signed-out render one shared "signed-out"
 * document — a device-global store again, wearing a scope. So it maps to null,
 * and a store read in that window refuses instead.
 *
 * Demo is a real actor, not an exception: `demoProfile(role)` returns the
 * compile-time constants `demo-<role>` / `demo-signal-lane`, so a demo device's
 * key is identical on every relaunch and the C-48 mount purge
 * (`use-demo-outbox-reset.ts`) still finds the document it is there to clear.
 */
export function actorScopeForProfile(
  profile: ActorScopeProfile
): ActorScope | null {
  if (profile.id === 'signed-out' || !profile.id) return null;
  if (!profile.organizationId) return null;
  return { userId: profile.id, orgId: profile.organizationId };
}

/**
 * Bind the scope for this render.
 *
 * Called during render rather than in an effect, deliberately: children read the
 * durable stores from their own effects and event handlers, and an effect in the
 * parent runs AFTER the children's. A one-render window with the previous
 * actor's scope still bound is exactly the cross-user drain this change exists
 * to remove. The call is idempotent and has no React state, so running it on
 * every render (including a Strict Mode double render) changes nothing.
 */
export function useActorScopeBinding(profile: ActorScopeProfile): void {
  bindActorScope(actorScopeForProfile(profile));
}
