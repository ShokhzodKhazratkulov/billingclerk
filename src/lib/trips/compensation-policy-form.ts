/**
 * Client-safe form model for Trip driver-pay policy revisions.
 *
 * ZERO-SERVER-IMPORT MODULE (defect class C-8): zod-free at runtime except for
 * the shared contract types, and nothing here reaches db/withOrg/pg.
 *
 * It converts what an operator types into the EXACT wire shape
 * `tripCompensationPolicyRevisionSchema` accepts — including that schema's
 * basis rules, which forbid any rate field the chosen basis does not use. Money
 * crosses to integer cents exactly once, at this submit edge, through
 * `parseTripDollarsToCents` (money.ts underneath); the driver share crosses to
 * basis points through the same half-up hundredths conversion, never a
 * hand-rolled `parseFloat(x) * 100` (defect class C-5).
 */
import { dateDayStartInTimeZone } from "../date-utils";
import { type Cents, toCents, normalizeDollarInput } from "../money";
import type {
  TripCompensationPolicyRevisionInput,
  TripCompensationPolicyView,
} from "./compensation-contract";
import { parseTripDollarsToCents } from "./compensation-view";
import { COMPENSATION_BASES, type CompensationBasis } from "./vocabulary";

/** The five rate inputs `tripCompensationPolicyRevisionSchema` knows about. */
export const TRIP_POLICY_RATE_FIELDS = [
  "percentBps",
  "flatCents",
  "perVehicleCents",
  "perMileCents",
  "perStopCents",
] as const;
export type TripPolicyRateField = (typeof TRIP_POLICY_RATE_FIELDS)[number];

/**
 * Which rate each basis REQUIRES. Mirrors the route contract's `superRefine`
 * exactly: every basis except Hybrid and Manual requires one field and forbids
 * the other four; Hybrid requires at least one; Manual forbids all five.
 * `compensation-policy-form.test.ts` re-validates every payload this module
 * builds against the real schema, so a drift here fails the suite rather than
 * a live 400.
 */
export const TRIP_POLICY_BASIS_FIELDS: Record<
  CompensationBasis,
  readonly TripPolicyRateField[]
> = {
  PercentGross: ["percentBps"],
  FlatPerTrip: ["flatCents"],
  FlatPerLoad: ["flatCents"],
  PerVehicle: ["perVehicleCents"],
  PerMile: ["perMileCents"],
  PerStop: ["perStopCents"],
  Hybrid: TRIP_POLICY_RATE_FIELDS,
  Manual: [],
};

export const TRIP_POLICY_BASIS_LABELS: Record<CompensationBasis, string> = {
  PercentGross: "Percent of Trip gross",
  FlatPerTrip: "Flat rate per Trip",
  FlatPerLoad: "Flat rate per load",
  PerVehicle: "Per vehicle moved",
  PerMile: "Per recorded mile",
  PerStop: "Per stop",
  Hybrid: "Hybrid (combine components)",
  Manual: "Manual amount entered at closeout",
};

export const TRIP_POLICY_BASIS_HELP: Record<CompensationBasis, string> = {
  PercentGross: "The driver keeps this share of the Trip's allocated gross.",
  FlatPerTrip: "One flat amount for the whole Trip, regardless of load count.",
  FlatPerLoad: "The flat amount is paid once per load on the Trip.",
  PerVehicle: "The rate is paid for every vehicle actually moved.",
  PerMile: "Paid from RECORDED Trip miles; closeout must capture actual miles or the server refuses.",
  PerStop: "The rate is paid for every stop on the run.",
  Hybrid: "Combine any of the components below. At least one is required.",
  Manual: "No computable rate. Someone enters the agreed amount at closeout every Trip.",
};

export const TRIP_POLICY_RATE_LABELS: Record<TripPolicyRateField, string> = {
  percentBps: "Driver share of gross",
  flatCents: "Flat amount",
  perVehicleCents: "Rate per vehicle",
  perMileCents: "Rate per mile",
  perStopCents: "Rate per stop",
};

export interface TripPolicyFormState {
  driverId: string;
  basis: CompensationBasis;
  /** Percent typed as a percent ("27.5"), converted to basis points at submit. */
  percent: string;
  flat: string;
  perVehicle: string;
  perMile: string;
  perStop: string;
  /** "" = start now (the server stamps `new Date()`), else a YYYY-MM-DD day. */
  effectiveDay: string;
}

export const EMPTY_TRIP_POLICY_FORM: TripPolicyFormState = {
  driverId: "",
  basis: "PercentGross",
  percent: "",
  flat: "",
  perVehicle: "",
  perMile: "",
  perStop: "",
  effectiveDay: "",
};

/** Which form key carries each wire rate field. */
const FIELD_INPUT: Record<TripPolicyRateField, keyof TripPolicyFormState> = {
  percentBps: "percent",
  flatCents: "flat",
  perVehicleCents: "perVehicle",
  perMileCents: "perMile",
  perStopCents: "perStop",
};

export type TripPolicyFormParse =
  | { ok: true; payload: TripCompensationPolicyRevisionInput }
  | { ok: false; field: keyof TripPolicyFormState; message: string };

/**
 * Driver share percent → basis points.
 *
 * A percent is NOT money, so this does not pretend to be: it accepts only a
 * complete 0–100 percent with at most two decimals, then reuses money.ts's one
 * half-up hundredths conversion (`toCents("27.5")` is 2750, exactly the basis
 * points the contract wants). The prefix-parse trap is the same one that turns
 * "12-15" into 12 — refused here, not rescued.
 */
export function parseDriverSharePercent(
  raw: string
): { ok: true; percentBps: number } | { ok: false; message: string } {
  const trimmed = raw.trim().replace(/%$/, "").trim();
  if (trimmed === "") {
    return { ok: false, message: "Enter the driver's share as a percent, for example 27.5." };
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(trimmed)) {
    return {
      ok: false,
      message: "Enter a complete percent between 0 and 100, for example 27.5.",
    };
  }
  const normalized = normalizeDollarInput(trimmed);
  if (normalized === null || normalized === "") {
    return {
      ok: false,
      message: "Enter a complete percent between 0 and 100, for example 27.5.",
    };
  }
  const percentBps = toCents(normalized);
  if (!Number.isSafeInteger(percentBps) || percentBps < 0 || percentBps > 10_000) {
    return { ok: false, message: "The driver's share must be between 0% and 100%." };
  }
  return { ok: true, percentBps };
}

function rateEntered(form: TripPolicyFormState, field: TripPolicyRateField): boolean {
  return String(form[FIELD_INPUT[field]]).trim() !== "";
}

/**
 * Form state → the POST body, or the FIRST refusal with the field that caused
 * it. Nothing partial is ever submitted: a rate that cannot be read completely
 * stops the whole revision instead of storing a rescued prefix.
 *
 * `timeZone` is the IANA zone the operator picked the day IN, passed in so this
 * module stays pure (no host-clock read). It is load-bearing MONEY math, not
 * cosmetics: a day converted at UTC midnight starts "2026-09-01" at 8:00 PM on
 * Aug 31 in EDT, so every Trip completed that evening would pay the NEW rate a
 * day early — and the same instant is what closes the PRIOR revision. This is
 * the `dateDayStartInTimeZone` case date-utils.ts documents and
 * settlement-date-codec.ts already follows.
 */
export function parseTripPolicyForm(
  form: TripPolicyFormState,
  timeZone: string
): TripPolicyFormParse {
  if (form.driverId.trim() === "") {
    return {
      ok: false,
      field: "driverId",
      message: "Choose the driver this pay policy applies to.",
    };
  }
  if (!COMPENSATION_BASES.includes(form.basis)) {
    return { ok: false, field: "basis", message: "Choose a pay basis." };
  }

  const allowed = TRIP_POLICY_BASIS_FIELDS[form.basis];
  const payload: TripCompensationPolicyRevisionInput = {
    driverId: form.driverId.trim(),
    basis: form.basis,
  };

  if (form.basis === "Hybrid" && !allowed.some((field) => rateEntered(form, field))) {
    return {
      ok: false,
      field: "basis",
      message: "A Hybrid policy needs at least one pay component.",
    };
  }

  for (const field of allowed) {
    const inputKey = FIELD_INPUT[field];
    const raw = String(form[inputKey]);
    // Hybrid takes whichever components were filled in; every other basis
    // requires its single field, so a blank one must refuse rather than send
    // an omitted rate the server would 400 on.
    if (form.basis === "Hybrid" && raw.trim() === "") continue;
    if (field === "percentBps") {
      const parsed = parseDriverSharePercent(raw);
      if (!parsed.ok) return { ok: false, field: inputKey, message: parsed.message };
      payload.percentBps = parsed.percentBps;
      continue;
    }
    const parsed = parseTripDollarsToCents(
      raw,
      `Enter the ${TRIP_POLICY_RATE_LABELS[field].toLowerCase()} in dollars.`
    );
    if (!parsed.ok) return { ok: false, field: inputKey, message: parsed.message };
    payload[field] = parsed.cents;
  }

  const day = form.effectiveDay.trim();
  if (day !== "") {
    // Returns null for an impossible day AND for an unusable zone — neither
    // may fall back to the host's own clock at a money boundary.
    const start = dateDayStartInTimeZone(day, timeZone);
    if (!start) {
      return {
        ok: false,
        field: "effectiveDay",
        message: "Enter the effective date as a real calendar day.",
      };
    }
    payload.effectiveFrom = start.toISOString();
  }

  return { ok: true, payload };
}

export type TripPolicyRevisionState = "active" | "scheduled" | "ended";

export interface TripPolicyRevision {
  policy: TripCompensationPolicyView;
  state: TripPolicyRevisionState;
}

export interface TripPolicyDriverGroup {
  driverId: string;
  driverName: string;
  /** Newest effective window first. */
  revisions: TripPolicyRevision[];
  /** The revision the server would resolve right now, if any. */
  activePolicyId: string | null;
}

/**
 * Mirrors `resolveTripCompensationPolicyTx`: the revision in force at `asOf` is
 * the one whose window has started and has not closed. A future-dated revision
 * is "scheduled" — it is stored, and it is NOT what a Trip completing today
 * pays. Saying "active" for either would misreport the money.
 */
export function tripPolicyRevisionState(
  policy: TripCompensationPolicyView,
  asOf: Date
): TripPolicyRevisionState {
  const from = new Date(policy.effectiveFrom).getTime();
  const to = policy.effectiveTo == null ? null : new Date(policy.effectiveTo).getTime();
  const now = asOf.getTime();
  if (from > now) return "scheduled";
  if (to != null && to <= now) return "ended";
  return "active";
}

/** Group the flat server list into per-driver revision histories. */
export function groupTripPolicyRevisions(
  policies: readonly TripCompensationPolicyView[],
  asOf: Date
): TripPolicyDriverGroup[] {
  const groups = new Map<string, TripPolicyDriverGroup>();
  for (const policy of policies) {
    const group = groups.get(policy.driverId) ?? {
      driverId: policy.driverId,
      driverName: policy.driverName,
      revisions: [],
      activePolicyId: null,
    };
    const state = tripPolicyRevisionState(policy, asOf);
    group.revisions.push({ policy, state });
    if (state === "active") group.activePolicyId = policy.id;
    groups.set(policy.driverId, group);
  }
  for (const group of groups.values()) {
    group.revisions.sort(
      (a, b) => b.policy.effectiveFrom.localeCompare(a.policy.effectiveFrom)
    );
  }
  return [...groups.values()].sort((a, b) => a.driverName.localeCompare(b.driverName));
}

/** Integer cents from the server, formatted at the render edge only. */
function money(cents: Cents | null, formatCents: (cents: Cents) => string): string | null {
  return cents == null ? null : formatCents(cents);
}

/**
 * One human sentence for a stored revision's rate, built ONLY from fields the
 * server actually sent. A basis whose rate arrived null is named as missing —
 * never rendered as $0.00, which is a rate an org could have really chosen.
 */
export function describeTripPolicyRate(
  policy: TripCompensationPolicyView,
  formatCents: (cents: Cents) => string,
  formatPercentBps: (percentBps: number) => string
): string {
  const parts: string[] = [];
  if (policy.percentBps != null) parts.push(`${formatPercentBps(policy.percentBps)} of gross`);
  const flat = money(policy.flatCents, formatCents);
  if (flat) parts.push(policy.basis === "FlatPerLoad" ? `${flat} per load` : `${flat} per Trip`);
  const perVehicle = money(policy.perVehicleCents, formatCents);
  if (perVehicle) parts.push(`${perVehicle} per vehicle`);
  const perMile = money(policy.perMileCents, formatCents);
  if (perMile) parts.push(`${perMile} per mile`);
  const perStop = money(policy.perStopCents, formatCents);
  if (perStop) parts.push(`${perStop} per stop`);
  if (parts.length > 0) return parts.join(" + ");
  return policy.basis === "Manual"
    ? "Amount entered at closeout"
    : "No rate recorded on this revision";
}
