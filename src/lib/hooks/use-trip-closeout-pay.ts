"use client";

/**
 * Client orchestration for the optional "record driver pay now" step at office
 * closeout.
 *
 * There is NO new server route: this drives the two POSTs that already exist
 * (compensation/preview, then compensation) AFTER POST /complete has returned
 * 2xx. The server's completion path stays uncoupled from pay, so this hook's
 * whole job is to keep the two outcomes separable — a refused pay step reports
 * itself while the completion stands (see closeout-pay.ts).
 *
 * The operator's dollars are validated BEFORE the completion POST runs
 * (`prepare`), so an unreadable amount can never strand a Trip that was
 * completed for a pay step that then refuses to start (C-5).
 */
import * as React from "react";
import type { Cents } from "@/lib/money";
import {
  IDLE_TRIP_CLOSEOUT_PAY,
  type TripCloseoutPayState,
} from "@/lib/trips/closeout-pay";
import { parseManualDriverPayDollars } from "@/lib/trips/compensation-view";
import {
  tripDriverPayFailure,
  useConfirmTripCompensation,
  useTripCompensationPreview,
} from "./use-trip-compensation";

function requestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `trip-closeout-pay-${Date.now()}-${Math.random()}`;
}

export interface TripCloseoutPayControl {
  offered: boolean;
  armed: boolean;
  manualDollars: string;
  manualError: string | null;
  state: TripCloseoutPayState;
  setArmed: (armed: boolean) => void;
  setManualDollars: (value: string) => void;
  /**
   * Validate the operator's optional manual amount BEFORE the completion POST.
   * `{ ok: false }` means do not complete yet — the refusal is on screen.
   */
  prepare: () => { ok: true; manualCents: Cents | null } | { ok: false };
  /** Call with the completion POST's success: the Trip is now Completed. */
  start: (manualCents: Cents | null) => void;
  confirm: () => void;
  dismiss: () => void;
}

export function useTripCloseoutPay(
  tripId: string,
  options: { offered: boolean }
): TripCloseoutPayControl {
  const preview = useTripCompensationPreview(tripId);
  const confirmPay = useConfirmTripCompensation(tripId);
  const [armed, setArmed] = React.useState(false);
  const [manualDollars, setManualDollars] = React.useState("");
  const [manualError, setManualError] = React.useState<string | null>(null);
  const [manualCents, setManualCents] = React.useState<Cents | null>(null);
  const [state, setState] = React.useState<TripCloseoutPayState>(IDLE_TRIP_CLOSEOUT_PAY);

  const prepare = (): { ok: true; manualCents: Cents | null } | { ok: false } => {
    if (manualDollars.trim() === "") {
      setManualError(null);
      setManualCents(null);
      return { ok: true, manualCents: null };
    }
    const parsed = parseManualDriverPayDollars(manualDollars);
    if (!parsed.ok) {
      setManualError(parsed.message);
      return { ok: false };
    }
    setManualError(null);
    setManualCents(parsed.cents);
    return { ok: true, manualCents: parsed.cents };
  };

  const start = (cents: Cents | null) => {
    setManualCents(cents);
    // `completed` is set here and never unset: POST /complete already returned
    // 2xx by the time this runs.
    setState({
      phase: "calculating",
      completed: true,
      preview: null,
      failure: null,
      failedStep: null,
    });
    preview.mutate(
      { manualDriverPayCents: cents },
      {
        onSuccess: (value) =>
          setState((current) => ({
            ...current,
            phase: "review",
            preview: value,
            failure: null,
            failedStep: null,
          })),
        onError: (error) =>
          setState((current) => ({
            ...current,
            phase: "failed",
            failure: tripDriverPayFailure(error),
            failedStep: "preview",
          })),
      }
    );
  };

  const confirm = () => {
    setState((current) => ({ ...current, phase: "recording", failure: null, failedStep: null }));
    confirmPay.mutate(
      {
        requestId: requestId(),
        ...(manualCents != null ? { manualDriverPayCents: manualCents } : {}),
      },
      {
        onSuccess: () => setState((current) => ({ ...current, phase: "recorded" })),
        onError: (error) =>
          setState((current) => ({
            ...current,
            phase: "failed",
            failure: tripDriverPayFailure(error),
            failedStep: "confirm",
          })),
      }
    );
  };

  const dismiss = () => {
    preview.reset();
    confirmPay.reset();
    setArmed(false);
    setManualDollars("");
    setManualError(null);
    setManualCents(null);
    setState(IDLE_TRIP_CLOSEOUT_PAY);
  };

  return {
    offered: options.offered,
    armed: options.offered && armed,
    manualDollars,
    manualError,
    state: options.offered ? state : IDLE_TRIP_CLOSEOUT_PAY,
    setArmed: (next) => {
      setArmed(next);
      if (!next) {
        setManualDollars("");
        setManualError(null);
      }
    },
    setManualDollars: (value) => {
      setManualDollars(value);
      setManualError(null);
    },
    prepare,
    start,
    confirm,
    dismiss,
  };
}
