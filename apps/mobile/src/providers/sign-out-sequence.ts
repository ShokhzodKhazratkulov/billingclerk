/**
 * The order sign-out happens in, and what refuses it.
 *
 * Split out of `app-provider.tsx` at this repository's 600-line ceiling, and the
 * seam is a real one: the provider owns React wiring, this owns the SEQUENCE —
 * which is the part with rules, and the part that had none. `app-provider.tsx`
 * is a `.tsx` the `environment: 'node'` suite never collects, so a decision left
 * inside it is a decision nothing can assert.
 *
 * THE DEFECT THIS EXISTS FOR (F1). A workspace switch was gated on the durable
 * backlog (`assertWorkspaceSwitchSafe`); sign-out — the twin transition, and the
 * one a driver takes at the end of every shift — ran ungated. It cleared the
 * query cache and the stored organization and left the driver outbox, the
 * inspection store and the PTI store on the device, so the next person to sign
 * in on the same phone drained the previous driver's COD attestations and signed
 * inspections under their own cookie.
 */
import { signOutAfterDeviceRevocation } from '@/lib/sign-out-privacy';
import type { ActorScope } from '@/lib/actor-scope';

export interface SignOutSequence {
  /** The actor signing out, or null when there is nothing attributable to
   *  drain (a signed-out render, or a bootstrap that never landed). */
  scope: ActorScope | null;
  /** `assertSignOutSafe`. Injected so this module holds no durable-store
   *  import and the refusal can be asserted in node. */
  assertDrained: (scope: ActorScope) => Promise<void>;
  suspendRegistration: () => Promise<void>;
  revokeInstallation: () => Promise<void>;
  resumeRegistration: () => void;
  closeServerSession: () => Promise<void>;
  clearLocalData: () => void;
}

export async function runSignOut(sequence: SignOutSequence): Promise<void> {
  // FIRST, before the device registration is suspended or the server session is
  // touched, so a refusal leaves the driver exactly where they were — still
  // signed in, still able to sync the work that is holding them. Refusing
  // halfway would be worse than not refusing at all.
  // `more-screen.tsx` surfaces the throw as "Sign out incomplete".
  if (sequence.scope) await sequence.assertDrained(sequence.scope);
  await sequence.suspendRegistration();
  await signOutAfterDeviceRevocation({
    revokeDevice: async () => {
      try {
        await sequence.revokeInstallation();
      } catch (cause) {
        // Revocation did not happen, so the authenticated session stays open
        // and normal registration must resume.
        sequence.resumeRegistration();
        throw new Error(
          `This iPhone could not be removed from notifications, so the session was kept open. ${detailOf(cause)}`
        );
      }
    },
    signOutSession: async () => {
      try {
        await sequence.closeServerSession();
      } catch (cause) {
        throw new Error(
          `The server session could not be closed. ${detailOf(cause)}`
        );
      }
    },
    // The Better Auth Expo plugin clears its local cookie/session cache before
    // dispatching /sign-out, including when that request fails.
    clearLocalData: sequence.clearLocalData,
  });
}

function detailOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'The server did not respond.';
}
