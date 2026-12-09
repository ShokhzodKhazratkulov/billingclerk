/**
 * The Finish action on the inspection screen — the whole decision path, lifted
 * out of the component.
 *
 * Two reasons, and the second is the one that matters. `inspection-screen.tsx`
 * sits at the 600-line ceiling and the attestation adds to it. But `finish()`
 * was also the only function on the sign path in this package with no test:
 * apps/mobile has no React renderer in its test setup, so a function that lives
 * inside a component is unreachable by construction. Everything Finish DECIDES
 * now lives here and runs against the real repository. The component keeps the
 * signature refs, the spinner and the message line.
 *
 * The ordering below is load-bearing and is asserted, not merely written:
 * refuse before persisting, persist the name before capturing a signature,
 * capture every required signature before queueing the finish, and queue the
 * finish before syncing. `queueInspectionFinish` is what stamps
 * `finishQueuedAt` and mints the commands the drain loop then claims, so a sync
 * that runs ahead of it sends an inspection that is not finished.
 */
import * as Location from 'expo-location';
import {
  queueInspectionFinish,
  patchSession,
  stageSignature,
  type DurableInspectionSession,
  type InspectionPhase,
} from './repository';
import type { SignatureRole } from './store';

/**
 * A mutable box guarding re-entry. `useRef` satisfies it in the screen and an
 * object literal satisfies it in a test, which is the point — a double tap on
 * Finish must not queue the inspection twice, and that property should be
 * provable without a renderer.
 */
export interface FinishGuard {
  current: boolean;
}

export interface FinishInspectionInput {
  phase: InspectionPhase;
  /** Raw field value; trimmed here so the trim is covered by the same tests. */
  signerName: string;
  /** `canProceedToSign(capture)` — the required-angle gate. */
  canSign: boolean;
  /** `preSignWarning(capture)` — why `canSign` is false, in the driver's words. */
  signWarning: string | null;
}

export interface FinishInspectionEffects {
  /** The screen's optimistic write, which owns its own persistence queue. */
  persist: (
    patch: Partial<DurableInspectionSession>
  ) => Promise<DurableInspectionSession>;
  /** The signature pad for this role, or null/undefined when it drew nothing. */
  captureSignature: (role: SignatureRole) => Promise<string | null | undefined>;
  sync: (
    session: DurableInspectionSession
  ) => Promise<DurableInspectionSession>;
  onSession: (session: DurableInspectionSession) => void;
  onCommands: (sessionKey: string) => Promise<void>;
  /** Re-read the load list once the server has actually completed the stop. */
  refreshLoads: () => Promise<void>;
  /**
   * Close the stop out if this was the last vehicle on the manifest, releasing
   * every held `confirm-workflow`. Injected because the manifest lives on the
   * load, and this module never sees loads.
   */
  closeOutIfComplete: (loadId: string, phase: InspectionPhase) => Promise<void>;
}

export type FinishOutcome =
  /** A finish was already running; the caller must not touch the UI. */
  | { status: 'busy' }
  | { status: 'refused'; message: string }
  | {
      status: 'completed' | 'queued';
      session: DurableInspectionSession;
      message: string;
    };

const SIGNATURE_REFUSAL: Record<SignatureRole, string> = {
  consignor: 'Consignor signature is required.',
  driver: 'Driver signature is required.',
  consignee: 'Consignee signature is required.',
};

/**
 * Where the signature was taken, or null.
 *
 * NEVER prompts. `getForegroundPermissionsAsync` reads the current grant;
 * asking here would put a system dialog in front of a driver mid-signature, and
 * a refusal must not be able to block the finish — an inspection with no
 * coordinate is still a valid inspection, and one the driver cannot complete is
 * not. `getLastKnownPositionAsync` for the same reason: it returns what the OS
 * already has instead of holding the finish open for a fresh GPS fix.
 */
/**
 * How stale a fix may be and still describe where the signature happened.
 *
 * `getLastKnownPositionAsync` will hand back whatever the OS has, which on a
 * phone that drove 200 miles since its last fix is a coordinate from the
 * previous city. Ten minutes is generous for a driver standing at a dock and
 * still far tighter than "whatever is cached".
 */
export const SIGNATURE_LOCATION_MAX_AGE_MS = 10 * 60 * 1000;

export async function signatureLocation(): Promise<{
  lat: number;
  lng: number;
  capturedAt: string | null;
  accuracyMeters: number | null;
} | null> {
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) return null;
    // BOUNDED. Past the bound the OS returns null rather than a stale fix, and
    // recording nothing is the honest answer: a wrong coordinate on a bill of
    // lading impeaches the whole record, while a missing one merely proves
    // nothing. The provenance travels with the fix so the document can show it.
    const location = await Location.getLastKnownPositionAsync({
      maxAge: SIGNATURE_LOCATION_MAX_AGE_MS,
    });
    return location
      ? {
          lat: location.coords.latitude,
          lng: location.coords.longitude,
          capturedAt: Number.isFinite(location.timestamp)
            ? new Date(location.timestamp).toISOString()
            : null,
          accuracyMeters: location.coords.accuracy ?? null,
        }
      : null;
    // Both calls REJECT on iOS — location services switched off system-wide
    // mid-finish, or CoreLocation erroring — and an uncaught rejection here
    // surfaces as a refusal at the worst possible moment: both signatures are
    // staged, nothing is queued yet, and the consignor is walking away. The
    // guarantee above is "never blocks", so a location failure has to cost the
    // coordinate and nothing else.
  } catch {
    return null;
  }
}

/**
 * Which signatures this phase still owes.
 *
 * Pickup takes both the consignor's and the driver's; Delivery takes the
 * consignee's alone. Roles already staged are skipped so a retry after a failed
 * sync does not ask the same person to sign twice — a staged signature is
 * already on disk and already in the payload.
 */
export function requiredSignatureRoles(
  phase: InspectionPhase,
  signatures: Partial<Record<SignatureRole, string>>
): SignatureRole[] {
  const roles: SignatureRole[] =
    phase === 'Pickup' ? ['consignor', 'driver'] : ['consignee'];
  return roles.filter((role) => !signatures[role]);
}

/**
 * The message the driver reads when Finish succeeds.
 *
 * `completedAt` is set only when the server answered — but `confirm-workflow`
 * is withheld until the driver asserts the whole STOP is closed out
 * (`assertStopCloseout`), so for every vehicle short of the one that closes
 * the stop, `completed` is false regardless of signal. The old copy — "It
 * will finish after reconnection" — blamed connectivity for that, which is
 * false the moment the phone has a bar: the real reason is the closeout gate,
 * not the network. C-31.
 */
export function finishMessage(
  phase: InspectionPhase,
  completed: boolean
): string {
  return completed
    ? `${phase} inspection completed.`
    : 'Signed and saved. Complete the stop when every vehicle is done.';
}

export async function finishInspection(
  guard: FinishGuard,
  input: FinishInspectionInput,
  effects: FinishInspectionEffects
): Promise<FinishOutcome> {
  // Synchronous, before the first await, so a second tap in the same tick sees
  // the guard already held.
  if (guard.current) return { status: 'busy' };
  guard.current = true;
  /**
   * The session as of the moment the finish was stamped, or null while it still
   * has not been. Everything after `queueInspectionFinish` is delivery, not
   * decision: the stamp and the commands are already durable, so a later
   * failure changes what the driver should be TOLD, never whether the
   * inspection is finished.
   */
  let queued: DurableInspectionSession | null = null;
  try {
    if (!input.canSign) {
      throw new Error(
        input.signWarning ?? 'Capture every required angle before signing.'
      );
    }
    let current = await effects.persist({ signerName: input.signerName.trim() });
    if (!current.signerName) throw new Error('Enter the signer’s full name.');

    for (const role of requiredSignatureRoles(input.phase, current.signatures)) {
      const uri = await effects.captureSignature(role);
      if (!uri) throw new Error(SIGNATURE_REFUSAL[role]);
      current = await stageSignature(current, role, uri);
    }
    effects.onSession(current);
    if (current.evidence.length === 0) {
      throw new Error('Take at least one photo before signing.');
    }

    current = await patchSession(current, { signatureLocation: await signatureLocation() });
    // The name that passed readiness on THIS tap travels with the sign command
    // (D-2026-0909-9), so nothing later re-reads it off a store a concurrent
    // writer may have regressed.
    current = await queueInspectionFinish(current, input.signerName.trim());
    queued = current;
    // The closeout gate's SATISFYING PATH (DEFECT_LOG C-26). The confirm this
    // finish just minted is withheld until the whole stop is closed out, so
    // something has to close it: when this was the last vehicle on the
    // manifest, every held confirm on the load is released together. Before the
    // gate, each vehicle's confirm raced the load gate as it finished and the
    // losers came back refused.
    await effects.closeOutIfComplete(current.loadId, input.phase);
    effects.onSession(current);
    await effects.onCommands(current.key);

    current = await effects.sync(current);
    const completed = Boolean(current.completedAt);
    if (completed) await effects.refreshLoads();
    return {
      status: completed ? 'completed' : 'queued',
      session: current,
      message: finishMessage(input.phase, completed),
    };
  } catch (cause) {
    // A failure AFTER the stamp is a delivery problem, not a refusal. Network
    // failures cannot reach here — `syncInspectionSession` detects offline up
    // front and defers every per-command failure rather than throwing — but a
    // store or disk error can, and reporting "Saved inspection session is
    // missing." over a finish that is durably queued tells a driver their
    // signed stop failed when the outbox is about to send it. The underlying
    // error is not lost: the command stays queued and the sync banner keeps
    // showing the pending count.
    if (queued) {
      return {
        status: 'queued',
        session: queued,
        message: finishMessage(input.phase, false),
      };
    }
    return {
      status: 'refused',
      message:
        cause instanceof Error
          ? cause.message
          : 'Could not finish the inspection.',
    };
  } finally {
    guard.current = false;
  }
}
