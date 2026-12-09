/**
 * Client-safe derivation of every state the Trip Financial tab must render.
 *
 * ZERO-SERVER-IMPORT MODULE (defect class C-8). It takes only what the browser
 * already holds — the org Trip settings flag, the actor's role, and the literal
 * GET /api/trips/{id}/compensation outcome — and decides WHICH server-returned
 * fact to name. It never computes an amount, never substitutes a fallback, and
 * names an unrecognized failure explicitly rather than drawing a blank or a $0
 * (defect class C-5).
 */
import { type Cents, normalizeDollarInput, toCents } from "../money";
import type { TripCompensationPreview } from "./compensation-contract";
import { canViewTripPay } from "./permissions";
import type { CompensationComponent } from "./types";

/** Prisma `Int` ceiling shared with compensation.ts (PostgreSQL INTEGER). */
const DB_INT_MAX_CENTS = 2_147_483_647;

/** The shape `RequestJsonError` hands the UI for a non-2xx compensation read. */
export interface TripDriverPayFailure {
  status: number;
  code: string | null;
  message: string;
}

export type TripDriverPayTone = "info" | "warning" | "danger";

export interface TripDriverPayBlockedView {
  kind: "blocked";
  /** The server's own code, or `http_<status>` when it sent none. */
  code: string;
  headline: string;
  guidance: string;
  /** The server's verbatim message — always rendered, never summarized away. */
  serverMessage: string;
  tone: TripDriverPayTone;
  /** True only for the one refusal that office closeout clears by itself. */
  awaitingCompletion: boolean;
}

export type TripCompensationRecord = NonNullable<
  TripCompensationPreview["activeCompensation"]
>;

export type TripDriverPayView =
  | { kind: "loading" }
  | { kind: "feature_disabled" }
  /**
   * The org switch is off, but Trip command history shows a confirmed pay
   * record that was never voided. DELETE /compensation deliberately skips the
   * driver-pay switch so recovery survives a kill-switch, so the void control
   * must still be reachable here. The read route does NOT skip it, so no
   * amount is available — and none is invented.
   */
  | { kind: "feature_disabled_recorded"; confirmedAt: string }
  | { kind: "role_hidden" }
  /** Not asked yet: the Trip is not Completed, so the server would refuse. */
  | { kind: "awaiting_completion" }
  | TripDriverPayBlockedView
  | { kind: "unconfirmed"; preview: TripCompensationPreview; manual: boolean }
  | { kind: "recorded"; preview: TripCompensationPreview; record: TripCompensationRecord };

interface BlockedCopy {
  headline: string;
  guidance: string;
  tone: TripDriverPayTone;
  awaitingCompletion?: true;
}

/**
 * One entry per code `compensation-http.ts` can return for the read path
 * (`TripCompensationReadFailureCode` plus the two feature-switch codes from
 * `tripWriteExceptionResponse`). A code missing from this table still renders
 * an explicit explanation through {@link unrecognizedFailure}.
 */
const BLOCKED_COPY: Record<string, BlockedCopy> = {
  TRIP_DRIVER_PAY_DISABLED: {
    headline: "Trip-based driver pay is turned off for this organization",
    guidance:
      "Turn it on in Settings → Trip Operations. While it is off the server calculates no Trip pay at all.",
    tone: "info",
  },
  TRIP_OPERATIONS_DISABLED: {
    headline: "Trip Operations is turned off for this organization",
    guidance:
      "Trip pay reads are refused while the feature switch is off. Re-enable Trip Operations in Settings.",
    tone: "info",
  },
  trip_not_found: {
    headline: "This Trip is no longer readable",
    guidance: "Reopen the Trip list — the record was removed or belongs to another organization.",
    tone: "warning",
  },
  trip_driver_missing: {
    headline: "No driver is assigned to this Trip",
    guidance:
      "Assign a driver before pay can be calculated. An unassigned Trip has no policy to resolve.",
    tone: "warning",
  },
  trip_not_completed: {
    headline: "Driver pay opens after office closeout",
    guidance:
      "Complete the Trip first. Until then the server refuses confirmation with HTTP 409 trip_not_completed — this panel shows no estimate in its place.",
    tone: "info",
    awaitingCompletion: true,
  },
  trip_compensation_policy_not_found: {
    headline: "No Trip pay policy applies to this driver",
    guidance:
      "Add a Trip-scoped compensation policy effective on the completion date. The Direct-load driver margin is never substituted here.",
    tone: "warning",
  },
  trip_compensation_mileage_missing: {
    headline: "Mileage-based pay needs recorded Trip miles",
    guidance:
      "Record actual miles during closeout. A per-mile policy is never paid from an assumed distance.",
    tone: "warning",
  },
  trip_compensation_manual_pay_missing: {
    headline: "This driver's policy pays a Manual amount",
    guidance:
      "A Manual policy has no computable rate, so the server returns no amount and this panel never invents one.",
    tone: "warning",
  },
  trip_compensation_source_invalid: {
    headline: "The pay basis for this Trip is incomplete",
    guidance:
      "The server rejected the source loads or allocations. Fix what the message below names, then reload.",
    tone: "warning",
  },
  response_invalid: {
    headline: "The driver-pay response did not match the expected contract",
    guidance:
      "The server answered 200 with a body this build cannot read — usually deploy skew. No amount is shown, because a missing amount is not zero.",
    tone: "danger",
  },
};

/**
 * The two refusals an operator-supplied amount can clear without any policy
 * CRUD. `calculateTripCompensation` accepts manual pay with NO policy at all
 * (compensation.ts: `if (!policy && context.manualDriverPayCents == null)
 * throw policy_not_found`), and a `Manual` policy requires it
 * (`manual_pay_missing`). Every other code needs different data.
 */
export function acceptsManualDriverPay(code: string): boolean {
  return code === "trip_compensation_policy_not_found" ||
    code === "trip_compensation_manual_pay_missing";
}

export type ManualDriverPayParse =
  | { ok: true; cents: Cents }
  | { ok: false; message: string };

/**
 * THE submit edge for every operator-typed Trip money field: a dollars STRING
 * becomes integer cents exactly once, through money.ts. `normalizeDollarInput`
 * rejects a partial parse ("12-15" must not become $12) before `toCents`
 * applies the one rounding policy — never parseFloat arithmetic, and never
 * toCents's silent 0 fallback on unreadable text (defect class C-5).
 *
 * `emptyMessage` is the ONLY thing a caller may vary, so the pay panel and the
 * policy form share one conversion instead of two drifting copies.
 */
export function parseTripDollarsToCents(
  raw: string,
  emptyMessage: string
): ManualDriverPayParse {
  const normalized = normalizeDollarInput(raw);
  if (normalized === null) {
    return {
      ok: false,
      message: "Enter a complete dollar amount, for example 1,250.50.",
    };
  }
  if (normalized === "") {
    return { ok: false, message: emptyMessage };
  }
  const cents = toCents(normalized);
  if (!Number.isSafeInteger(cents) || cents < 0) {
    return { ok: false, message: "Enter a non-negative dollar amount." };
  }
  if (cents > DB_INT_MAX_CENTS) {
    return { ok: false, message: "That amount is larger than the server can store." };
  }
  return { ok: true, cents };
}

/** Operator-entered driver pay for one Trip (closeout and the Financial tab). */
export function parseManualDriverPayDollars(raw: string): ManualDriverPayParse {
  return parseTripDollarsToCents(raw, "Enter the manual driver-pay amount.");
}

function unrecognizedFailure(failure: TripDriverPayFailure): TripDriverPayBlockedView {
  const restricted = failure.status === 403;
  return {
    kind: "blocked",
    code: failure.code ?? `http_${failure.status}`,
    headline: restricted
      ? "Driver pay is restricted for your role"
      : "Driver pay is unavailable for this Trip",
    guidance: restricted
      ? "The server refused this read. Ask an administrator or accountant to review Trip pay."
      : `The server refused with HTTP ${failure.status}${failure.code ? ` (${failure.code})` : ""}. No amount is shown because none was returned.`,
    serverMessage: failure.message,
    tone: restricted ? "info" : "danger",
    awaitingCompletion: false,
  };
}

export function blockedDriverPayView(failure: TripDriverPayFailure): TripDriverPayBlockedView {
  const copy = failure.code ? BLOCKED_COPY[failure.code] : undefined;
  if (!copy) return unrecognizedFailure(failure);
  return {
    kind: "blocked",
    code: failure.code as string,
    headline: copy.headline,
    guidance: copy.guidance,
    serverMessage: failure.message,
    tone: copy.tone,
    awaitingCompletion: copy.awaitingCompletion === true,
  };
}

export interface TripDriverPayViewInput {
  /** `undefined` while GET /api/settings/trips is in flight or unreadable. */
  driverPayEnabled: boolean | undefined;
  /** `undefined` while GET /api/me is still in flight. */
  role: string | undefined;
  /** The server's own completion gate: status Completed AND completedAt set. */
  tripCompleted: boolean;
  history: TripPayHistory;
  preview: TripCompensationPreview | undefined;
  /** True when this preview came from an operator-entered manual amount. */
  manual?: boolean;
  /** The settings read failure if there was one, else the compensation read's. */
  failure: TripDriverPayFailure | null;
}

/**
 * Resolution order is deliberate: a known-off org switch and an unprivileged
 * viewer are decided before any request outcome, so neither ever surfaces as a
 * raw 403 where an explanation belongs — except that a kill-switched org with a
 * standing confirmed record keeps its void path, because DELETE deliberately
 * skips the driver-pay switch. A failure still outranks "still loading", so an
 * unreadable settings read is named instead of spinning.
 */
export function deriveTripDriverPayView(input: TripDriverPayViewInput): TripDriverPayView {
  if (input.driverPayEnabled === false) {
    return input.history.recordStands && input.history.confirmedAt
      ? { kind: "feature_disabled_recorded", confirmedAt: input.history.confirmedAt }
      : { kind: "feature_disabled" };
  }
  if (input.role !== undefined && !canViewTripPay(input.role)) return { kind: "role_hidden" };
  if (input.failure) return blockedDriverPayView(input.failure);
  if (input.driverPayEnabled === undefined || input.role === undefined) return { kind: "loading" };
  if (!input.tripCompleted) return { kind: "awaiting_completion" };
  if (!input.preview) return { kind: "loading" };
  const record = input.preview.activeCompensation;
  return record
    ? { kind: "recorded", preview: input.preview, record }
    : { kind: "unconfirmed", preview: input.preview, manual: input.manual === true };
}

export interface TripPayHistory {
  confirmedAt: string | null;
  voidedAt: string | null;
  /** A confirm with no later void — the only evidence available with the switch off. */
  recordStands: boolean;
}

/**
 * Confirm/void history from the Trip command log. The compensation preview only
 * ever returns a NON-voided record and the read route refuses entirely while
 * the org switch is off, so this history is the only server evidence that a pay
 * record exists or was voided. It carries timestamps, never an amount.
 */
export function summarizeTripPayHistory(
  activity: readonly { command: string; createdAt: string }[]
): TripPayHistory {
  let confirmedAt: string | null = null;
  let voidedAt: string | null = null;
  for (const item of activity) {
    if (item.command === "confirm_compensation") {
      if (confirmedAt === null || item.createdAt > confirmedAt) confirmedAt = item.createdAt;
    } else if (item.command === "void_compensation") {
      if (voidedAt === null || item.createdAt > voidedAt) voidedAt = item.createdAt;
    }
  }
  return {
    confirmedAt,
    voidedAt,
    recordStands: confirmedAt !== null && (voidedAt === null || confirmedAt > voidedAt),
  };
}

const COMPONENT_LABEL: Record<CompensationComponent["kind"], string> = {
  percentGross: "Percent of Trip gross",
  flatTrip: "Flat rate per Trip",
  flatLoad: "Flat rate per load",
  vehicle: "Per vehicle moved",
  mile: "Per recorded mile",
  stop: "Per stop",
  manual: "Manual amount",
};

export function compensationComponentLabel(kind: CompensationComponent["kind"]): string {
  return COMPONENT_LABEL[kind];
}

/**
 * Display-only rendering of the DRIVER'S share in basis points. Note the
 * polarity trap documented in vocabulary.ts: `percentBps` is the driver's
 * share, the opposite of the legacy `Driver.marginPercent` company cut. This
 * value is never fed back into a money computation.
 */
export function formatDriverShareBps(percentBps: number): string {
  return `${(percentBps / 100).toFixed(2)}%`;
}
