/**
 * Client-safe view model for the OPTIONAL driver-pay step offered at office
 * closeout.
 *
 * ZERO-SERVER-IMPORT MODULE (defect class C-8).
 *
 * The step is pure client ORCHESTRATION of two endpoints that already exist —
 * POST /api/trips/{id}/compensation/preview then POST
 * /api/trips/{id}/compensation — run after POST /api/trips/{id}/complete has
 * already returned 2xx. The server's completion path is deliberately NOT
 * coupled to pay, which has one consequence this model exists to keep honest:
 *
 *   once the Trip is Completed, it stays Completed. A refusal in the pay step
 *   is its own refusal, reported next to the completion that DID happen, and
 *   the Trip's pay can still be finished from the Financial tab.
 *
 * Nothing here invents an amount: `payCents` is only ever a server-returned
 * integer-cents value, and `null` renders as words rather than $0.00 (C-5).
 */
import type { Cents } from "../money";
import type { TripCompensationPreview } from "./compensation-contract";
import type { TripDriverPayFailure } from "./compensation-view";
import { canWriteTripPay } from "./permissions";

export type TripCloseoutPayPhase =
  /** Not offered, or the operator did not opt in. */
  | "off"
  /** Opted in; the completion POST has not run yet. */
  | "armed"
  /** Completed; the preview POST is in flight. */
  | "calculating"
  /** Completed; the server returned an amount awaiting an explicit confirm. */
  | "review"
  /** Completed; the confirm POST is in flight. */
  | "recording"
  /** Completed AND pay confirmed. */
  | "recorded"
  /** Completed, and the pay step was refused. */
  | "failed";

export interface TripCloseoutPayState {
  phase: TripCloseoutPayPhase;
  /**
   * True from the instant POST /complete returns 2xx. A pay failure NEVER
   * clears it — the completion is a separate committed server fact.
   */
  completed: boolean;
  preview: TripCompensationPreview | null;
  failure: TripDriverPayFailure | null;
  /** Which POST refused, so the notice can say exactly what did not happen. */
  failedStep: "preview" | "confirm" | null;
}

export const IDLE_TRIP_CLOSEOUT_PAY: TripCloseoutPayState = {
  phase: "off",
  completed: false,
  preview: null,
  failure: null,
  failedStep: null,
};

/**
 * Whether to offer the step at all. Both writes it orchestrates run
 * requireRole(["admin", "accountant"]) plus the owner bypass, and the read
 * route refuses entirely while the org switch is off — so an operator who
 * cannot write pay is never shown a control the server would refuse. This is
 * convenience, not the gate (C-2).
 */
export function tripCloseoutPayOffered(input: {
  driverPayEnabled: boolean | undefined;
  role: string | undefined;
}): boolean {
  return input.driverPayEnabled === true && canWriteTripPay(input.role);
}

export interface TripCloseoutPayNotice {
  tone: "info" | "warning" | "danger" | "success";
  headline: string;
  /** The completion truth. Present whenever the Trip is actually Completed. */
  completionLine: string | null;
  lines: string[];
  /** The server's verbatim refusal plus its code — never paraphrased away. */
  serverMessage: { message: string; code: string } | null;
  /** Server-returned cents only; null means there is nothing to show yet. */
  payCents: Cents | null;
}

const COMPLETION_TRUTH =
  "Office closeout succeeded: this Trip is Completed. Nothing in the pay step below can undo that.";

const FINISH_ELSEWHERE =
  "The Trip's driver pay can still be reviewed, calculated, and confirmed from the Trip drawer's Financial tab.";

/**
 * The one confirm refusal that does NOT mean "nothing exists":
 * `compensation-server.ts` returns it when the Trip's single active pay slot is
 * already occupied (Draft or Confirmed) — typically a concurrent confirm that
 * won the race.
 */
const EXISTING_RECORD_CODE = "trip_compensation_exists";

/**
 * The two truths, always separable: what closeout did, and what the pay step
 * did. Returns null only while the step is genuinely idle.
 */
export function tripCloseoutPayNotice(
  state: TripCloseoutPayState
): TripCloseoutPayNotice | null {
  if (state.phase === "off" || state.phase === "armed") return null;
  const completionLine = state.completed ? COMPLETION_TRUTH : null;

  if (state.phase === "failed") {
    const step = state.failedStep === "confirm" ? "confirming" : "calculating";
    return {
      tone: "danger",
      headline: "The Trip is completed. Driver pay was NOT recorded.",
      completionLine,
      lines: [
        // "No pay record was created" is FALSE for the one refusal that means
        // a record already exists (a concurrent confirm won the race). Telling
        // an operator nothing exists when something does is the mis-narrated
        // refusal D-2026-0825-8 already cost us once.
        state.failure?.code === EXISTING_RECORD_CODE
          ? "A pay record already exists for this Trip; nothing was added. Review it in the Financial tab."
          : `The server refused while ${step} this Trip's driver pay. No pay record was created, and the completed Trip is unchanged.`,
        FINISH_ELSEWHERE,
      ],
      serverMessage: state.failure
        ? {
            message: state.failure.message,
            code: state.failure.code ?? `http_${state.failure.status}`,
          }
        : null,
      payCents: null,
    };
  }

  if (state.phase === "calculating" || state.phase === "recording") {
    return {
      tone: "info",
      headline: state.phase === "calculating"
        ? "Calculating this Trip's driver pay…"
        : "Recording this Trip's driver pay…",
      completionLine,
      lines: [],
      serverMessage: null,
      payCents: null,
    };
  }

  if (state.phase === "recorded") {
    return {
      tone: "success",
      headline: "Driver pay recorded for this Trip",
      completionLine,
      lines: [
        "The confirmed amount is what pays. Voiding it, if it turns out to be wrong, happens from the Financial tab.",
      ],
      serverMessage: null,
      payCents: state.preview?.calculation.driverPayCents ?? null,
    };
  }

  const existing = state.preview?.activeCompensation ?? null;
  return {
    tone: existing ? "warning" : "info",
    headline: "Review the calculated driver pay",
    completionLine,
    lines: existing
      ? [
          `This Trip already holds a ${existing.status} pay record, so the server will refuse a second one. Void the existing record from the Financial tab first.`,
        ]
      : [
          "The server calculated this from the driver's Trip pay policy (or the manual amount entered above). Nothing is owed until it is confirmed.",
        ],
    serverMessage: null,
    payCents: state.preview?.calculation.driverPayCents ?? null,
  };
}
