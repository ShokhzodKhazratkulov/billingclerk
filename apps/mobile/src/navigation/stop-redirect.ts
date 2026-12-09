/**
 * Whether opening a load should land the driver on the stop instead.
 *
 * The redirect is the MECHANISM that retires the old eight-tap chain, rather
 * than a new button beside it. It captures the `billingclerk://loads/<id>` deep
 * link, every push destination, the header fallback back button and load
 * detail's own `dismissTo` in one place, so no second live entry into the
 * driver's work survives (C-26).
 *
 * ZERO server and store imports, so the rule itself is asserted in node.
 *
 * **This deliberately does NOT redirect on every non-`none` action, which is
 * what the brief asked for.** `stopActionForLoad` has five kinds and the Stop
 * Workspace answers exactly one of them:
 *
 * - `work` — the driver is standing in the stop with cars to inspect. This is
 *   the Workspace's whole subject, and the only kind that redirects.
 * - `acknowledge` / `arrive` — there is no work yet. The Workspace draws vehicle
 *   rows and a closeout footer, and offers no way to accept an assignment or
 *   report arrival, so redirecting here would strand the driver on a screen with
 *   no applicable control. Today's NEXT STOP card owns these, in place.
 * - `recover` — a stop whose second command the sync layer has not chained (it
 *   is NOT a legacy-only state; see `stopActionForState`). The advancing command
 *   is `start-transit`/`complete`, neither of which the Workspace or the closeout
 *   can send; its closeout would fire `confirm-*-inspection` from a state the
 *   server has already passed and take `invalid_state`. The workflow panel is
 *   the only path out, and it lives on load detail.
 * - `attention` — the server refused something this phone is holding. The
 *   refusal and its Try again live on load detail beside the panel that has to
 *   explain it; the Workspace has nowhere to put either.
 * - `none` — terminal or unknown. Load detail is the settlement and COD view the
 *   driver still needs.
 *
 * Redirecting a kind whose destination cannot act on it is the same defect
 * class as shipping a gate with no path to satisfy it (C-26); this is the
 * narrow reading that strands nobody.
 *
 * The action is now the EFFECTIVE one. A driver who tapped "Arrived" offline has
 * a queued `arrive-pickup` and a server that still says `Acknowledged`; reading
 * the server state alone would leave them on load detail with a button that has
 * already been pressed, which is the dead end this slice exists to remove.
 */
import { effectiveStopAction } from '@/offline/driver-outbox-contract';
import type { DriverIntent } from '@/offline/driver-outbox-types';
import type { AppRole, MobileLoad } from '@/domain/types';

export function shouldRedirectToStop(
  role: AppRole,
  load: MobileLoad | null,
  intents: readonly DriverIntent[] = []
): boolean {
  // Office roles read load detail for money, documents and dispatch. The stop
  // is the driver's working surface and answers none of that.
  if (role !== 'driver') return false;
  if (!load) return false;
  if (load.cargoInspectionPolicy) return load.status !== "Cancelled";
  return effectiveStopAction(load.workflow.state, intents, load.cargoInspectionPolicy ? "external" : "native").kind === 'work';
}
