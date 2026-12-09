"use client";

/**
 * Presentation for the optional driver-pay step at office closeout.
 *
 * Pure props in, markup out. Two components, deliberately separate:
 *   - `TripCloseoutPayArm` sits INSIDE the completion dialog, before anything
 *     is submitted, and only asks whether to record pay after closeout.
 *   - `TripCloseoutPayNotice` reports what happened AFTER the completion POST
 *     succeeded — always naming the completion truth and the pay-step outcome
 *     as two separate facts (a refused pay step never reads as a failed
 *     closeout).
 *
 * Every amount shown is a server-returned integer-cents value through
 * `formatUSD`; a missing amount is words, never $0.00 (C-5).
 */
import * as React from "react";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Input } from "@/components/kit/input";
import { formatUSD } from "@/lib/money";
import {
  tripCloseoutPayNotice,
  type TripCloseoutPayState,
} from "@/lib/trips/closeout-pay";

export interface TripCloseoutPayArmProps {
  armed: boolean;
  manualDollars: string;
  manualError: string | null;
  disabled: boolean;
  onArmedChange: (armed: boolean) => void;
  onManualDollarsChange: (value: string) => void;
}

export function TripCloseoutPayArm({
  armed,
  manualDollars,
  manualError,
  disabled,
  onArmedChange,
  onManualDollarsChange,
}: TripCloseoutPayArmProps) {
  return (
    <div className="mb-4 border-l-4 border-l-border-strong bg-muted/25 px-3 py-3">
      <Checkbox
        checked={armed}
        disabled={disabled}
        onCheckedChange={(checked) => onArmedChange(checked === true)}
      >
        Record driver pay right after closeout
      </Checkbox>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        Optional. Closeout completes first; the pay step then runs as a separate action you
        confirm, and it can also be done later from the Financial tab.
      </p>
      {armed ? (
        <label
          htmlFor="trip-closeout-manual-driver-pay"
          className="mt-3 block text-xs font-semibold text-muted-foreground"
        >
          Manual driver pay (optional — dollars)
          <Input
            id="trip-closeout-manual-driver-pay"
            className="mt-1 max-w-[220px]"
            inputMode="decimal"
            placeholder="Leave empty to use the pay policy"
            value={manualDollars}
            disabled={disabled}
            onChange={(event) => onManualDollarsChange(event.target.value)}
          />
        </label>
      ) : null}
      {armed && manualError ? (
        <p role="alert" className="mt-2 text-xs font-semibold text-danger">
          {manualError}
        </p>
      ) : null}
    </div>
  );
}

export interface TripCloseoutPayNoticeProps {
  state: TripCloseoutPayState;
  tripNumber: string;
  pending: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}

const TONE_CLASS: Record<"info" | "warning" | "danger" | "success", string> = {
  info: "border-l-primary bg-primary/5",
  warning: "border-l-warning bg-warning-bg/30",
  danger: "border-l-danger bg-danger-bg/30",
  success: "border-l-success bg-success-bg/30",
};

export function TripCloseoutPayNotice({
  state,
  tripNumber,
  pending,
  onConfirm,
  onDismiss,
}: TripCloseoutPayNoticeProps) {
  const notice = tripCloseoutPayNotice(state);
  if (!notice) return null;
  // The Trip's one active pay slot is already occupied, so confirming here
  // would be a guaranteed 409 trip_compensation_exists. The notice already
  // says the record exists and where to void it; drawing a button whose only
  // outcome is a refusal would make that warning read as optional.
  const slotTaken = state.preview?.activeCompensation != null;
  const reviewable = state.phase === "review" && !slotTaken;
  return (
    <section className="space-y-3" aria-label={`Driver pay for Trip ${tripNumber}`}>
      {/* The completion is a committed server fact, so it is stated first and
          on its own, above whatever the pay step did. */}
      {notice.completionLine ? (
        <p role="status" className="border-l-4 border-l-success bg-success-bg/30 px-4 py-3 text-xs font-semibold leading-5 text-foreground">
          {notice.completionLine}
        </p>
      ) : null}

      <div className={`border-l-4 px-4 py-3 ${TONE_CLASS[notice.tone]}`} role="status">
        <p className="text-sm font-bold text-foreground">{notice.headline}</p>
        {notice.payCents == null ? null : (
          <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-foreground">
            {formatUSD(notice.payCents)}
          </p>
        )}
        <div className="mt-1 space-y-1 text-xs leading-5 text-muted-foreground">
          {notice.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          {notice.serverMessage ? (
            <p>
              <strong>Server said:</strong> {notice.serverMessage.message}{" "}
              <span className="font-mono">({notice.serverMessage.code})</span>
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {reviewable ? (
          <Button disabled={pending} onClick={onConfirm}>
            Record driver pay
          </Button>
        ) : null}
        <Button variant={reviewable ? "ghost" : "outline"} disabled={pending} onClick={onDismiss}>
          {reviewable ? "Not now" : "Close"}
        </Button>
      </div>
    </section>
  );
}
