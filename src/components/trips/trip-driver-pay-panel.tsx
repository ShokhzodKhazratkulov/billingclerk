"use client";

/**
 * Presentation for Trip driver pay. Pure props in, markup out — every amount is
 * a server-returned integer-cents value rendered through formatUSD, and every
 * state the compensation contract can produce gets explicit words instead of a
 * blank or a fabricated $0 (defect classes C-2 and C-5).
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { BlockSkeleton } from "@/components/kit/query-state";
import { formatUSD } from "@/lib/money";
import type { TripCompensationPreview } from "@/lib/trips/compensation-contract";
import {
  compensationComponentLabel,
  formatDriverShareBps,
  type TripCompensationRecord,
  type TripDriverPayFailure,
  type TripDriverPayView,
  type TripPayHistory,
} from "@/lib/trips/compensation-view";
import { canWriteTripPay } from "@/lib/trips/permissions";

function instant(value: string | null): string {
  if (!value) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function Line({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-border/70 py-2 last:border-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-right text-sm font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function Notice({
  tone,
  headline,
  children,
}: {
  tone: "info" | "warning" | "danger";
  headline: string;
  children: React.ReactNode;
}) {
  const toneClass = tone === "danger"
    ? "border-l-danger bg-danger-bg/30"
    : tone === "warning"
      ? "border-l-warning bg-warning-bg/30"
      : "border-l-primary bg-primary/5";
  return (
    <div className={`border-l-4 px-4 py-3 ${toneClass}`} role="status">
      <p className="text-sm font-bold text-foreground">{headline}</p>
      <div className="mt-1 space-y-1 text-xs leading-5 text-muted-foreground">{children}</div>
    </div>
  );
}

function componentDetail(component: TripCompensationPreview["calculation"]["components"][number]): string {
  if (component.kind === "percentGross") {
    return component.percentBps == null
      ? "Driver share not reported"
      : `${formatDriverShareBps(component.percentBps)} of Trip gross`;
  }
  if (component.kind === "manual") return "Amount entered at closeout";
  if (component.rateCents == null || component.units == null) return "Rate not reported";
  return `${component.units.toLocaleString()} × ${formatUSD(component.rateCents)}`;
}

function PolicyBreakdown({ preview }: { preview: TripCompensationPreview }) {
  const { calculation, context, policy } = preview;
  return (
    <div className="space-y-4">
      <dl>
        <Line
          label="Policy applied"
          value={policy
            ? `${policy.basis} · ${policy.driverName}`
            : "No stored policy — manual amount supplied"}
        />
        {policy ? (
          <Line
            label="Policy effective"
            value={`${instant(policy.effectiveFrom)} → ${policy.effectiveTo ? instant(policy.effectiveTo) : "open"}`}
          />
        ) : null}
        <Line label="Pay basis" value={calculation.basis} />
        <Line label="Trip gross basis" value={formatUSD(calculation.grossBasisCents)} />
        <Line label="Completed" value={instant(preview.completedAt)} />
      </dl>
      <div>
        <p className="text-3xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Pay components
        </p>
        <ul className="mt-2 divide-y rounded-md border" aria-label="Trip driver pay components">
          {calculation.components.map((component, index) => (
            <li
              key={`${component.kind}-${index}`}
              className="flex items-center justify-between gap-3 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="block text-xs font-bold text-foreground">
                  {compensationComponentLabel(component.kind)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {componentDetail(component)}
                </span>
              </span>
              <span className="font-mono text-sm font-bold tabular-nums text-foreground">
                {formatUSD(component.amountCents)}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <dl>
        <Line
          label="Loads · vehicles · stops"
          value={`${context.loadCount} · ${context.vehicleCount} · ${context.stopCount}`}
        />
        <Line
          label="Recorded miles"
          value={context.mileageBasisMiles == null
            ? "Not recorded"
            : `${context.mileageBasisMiles.toLocaleString()} mi`}
        />
        <Line label="Company contribution" value={formatUSD(calculation.contributionCents)} />
      </dl>
    </div>
  );
}

/**
 * The Financial tab's money headline. Shared with `trip-financial-tab.tsx` so
 * the two rules stay one rule: `px-4` matches every other left-ruled block in
 * that stack (Notice, ManualPayEntry), keeping the rail's text inset flush.
 */
export function TripMoneyHeadline({ label, amount, note }: { label: string; amount: string; note: string }) {
  return (
    <div className="border-l-4 border-primary bg-muted/35 px-4 py-4">
      <p className="text-3xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-foreground">{amount}</p>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">{note}</p>
    </div>
  );
}

const STATUS_BADGE: Record<TripDriverPayView["kind"], { label: string; variant: "info" | "neutral" | "warning" | "success" }> = {
  loading: { label: "Loading", variant: "neutral" },
  feature_disabled: { label: "Not configured", variant: "neutral" },
  feature_disabled_recorded: { label: "Recorded · feature off", variant: "warning" },
  role_hidden: { label: "Restricted", variant: "neutral" },
  awaiting_completion: { label: "Awaiting closeout", variant: "neutral" },
  blocked: { label: "Unavailable", variant: "warning" },
  unconfirmed: { label: "Preview only", variant: "info" },
  recorded: { label: "Recorded", variant: "success" },
};

/**
 * Manual driver pay for the two states the server can settle without any policy
 * CRUD: no resolvable policy, and a Manual-basis policy. The operator types
 * dollars; `parseManualDriverPayDollars` converts once, at submit, through
 * money.ts. The server still recalculates and remains the only authority.
 */
function ManualPayEntry({ manual }: { manual: TripManualPayControl }) {
  return (
    <div className="border-l-4 border-l-border-strong bg-card px-4 py-3">
      <label
        htmlFor="trip-manual-driver-pay"
        className="block text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground"
      >
        Manual driver pay for this Trip
      </label>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        Enter the agreed amount in dollars. The server recalculates the Trip split from it and
        stores integer cents; nothing is confirmed until you review the result.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Input
          id="trip-manual-driver-pay"
          className="max-w-[200px]"
          inputMode="decimal"
          placeholder="1,250.50"
          value={manual.value}
          onChange={(event) => manual.onChange(event.target.value)}
        />
        <Button variant="outline" disabled={manual.pending} onClick={manual.onPreview}>
          Calculate this amount
        </Button>
      </div>
      {manual.error ? (
        <p role="alert" className="mt-2 text-xs font-semibold text-danger">
          {manual.error}
        </p>
      ) : null}
    </div>
  );
}

function RecordedSummary({
  preview,
  record,
}: {
  preview: TripCompensationPreview;
  record: TripCompensationRecord;
}) {
  const drifted = record.driverPayCents !== preview.calculation.driverPayCents;
  return (
    <>
      <TripMoneyHeadline
        label={record.status === "Confirmed" ? "Confirmed driver pay" : "Draft driver pay"}
        amount={formatUSD(record.driverPayCents)}
        note={record.status === "Confirmed"
          ? `Confirmed ${instant(record.confirmedAt)}. This stored amount is what pays; voiding it releases the funding loads.`
          : "A Draft record holds this Trip's pay. It is not payable, and the server refuses a second confirmation while it exists."}
      />
      {drifted ? (
        <Notice tone="warning" headline="The stored amount differs from a fresh calculation">
          <p>
            Stored {formatUSD(record.driverPayCents)} · recalculated now{" "}
            {formatUSD(preview.calculation.driverPayCents)}. The stored record is what pays. Void
            and re-confirm only if the recalculated basis is the correct one.
          </p>
        </Notice>
      ) : null}
    </>
  );
}

/** Operator-entered manual pay: the dollars string stays here, cents at submit. */
export interface TripManualPayControl {
  value: string;
  error: string | null;
  pending: boolean;
  onChange: (value: string) => void;
  onPreview: () => void;
}

export interface TripDriverPayPanelProps {
  view: TripDriverPayView;
  role: string | undefined;
  /** Confirm/void timestamps from Trip command history. */
  history: TripPayHistory;
  pending: boolean;
  writeError: TripDriverPayFailure | null;
  /** Present only when the current state accepts a manual amount. */
  manual: TripManualPayControl | null;
  onConfirm: () => void;
  onVoidRequest: () => void;
}

export function TripDriverPayPanel({
  view,
  role,
  history,
  pending,
  writeError,
  manual,
  onConfirm,
  onVoidRequest,
}: TripDriverPayPanelProps) {
  // Server routes are the gate (requireRole on POST/DELETE); this only decides
  // whether drawing an action that would 403 is worth the click.
  const mayWrite = canWriteTripPay(role);
  const badge = STATUS_BADGE[view.kind];
  // DELETE clears whatever occupies the Trip's one active pay slot — Draft
  // included — so a Draft row must have an operator path out, not a dead end.
  const voidable = view.kind === "recorded" || view.kind === "feature_disabled_recorded";
  const voidLabel = view.kind === "recorded" && view.record.status !== "Confirmed"
    ? "Void draft pay"
    : "Void driver pay";
  const confirmable = view.kind === "unconfirmed";
  const showConfirm = confirmable || view.kind === "blocked" || view.kind === "awaiting_completion";
  return (
    <section className="space-y-4" aria-label="Trip driver pay">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-bold uppercase tracking-[0.14em] text-foreground">
          Driver pay
        </h3>
        <Badge variant={badge.variant}>{badge.label}</Badge>
      </div>

      {view.kind === "loading" ? <BlockSkeleton className="h-40" /> : null}

      {view.kind === "feature_disabled" ? (
        <Notice tone="info" headline="Estimated driver pay — not configured until Trip compensation is enabled">
          <p>
            Trip-based driver pay is off for this organization, so the server calculates no Trip
            pay and this Trip carries no pay record. Turn it on in Settings → Trip Operations.
          </p>
        </Notice>
      ) : null}

      {view.kind === "feature_disabled_recorded" ? (
        <Notice tone="warning" headline="Trip pay is switched off, but a confirmed record still stands">
          <p>
            Driver pay was confirmed on {instant(view.confirmedAt)} and has not been voided, so it
            still pays. Turning the feature off does not undo a confirmed record.
          </p>
          <p>
            The amount cannot be shown while the switch is off — the read route refuses and no
            figure is assumed. Voiding stays available for recovery.
          </p>
        </Notice>
      ) : null}

      {view.kind === "awaiting_completion" ? (
        <Notice tone="info" headline="Driver pay opens after office closeout">
          <p>
            This Trip is not Completed, so no pay has been requested from the server. Confirmation
            is refused with HTTP 409 trip_not_completed until closeout finishes, and no estimate is
            shown in its place.
          </p>
        </Notice>
      ) : null}

      {view.kind === "role_hidden" ? (
        <Notice tone="info" headline="Driver pay is visible to dispatch, accounting, and administrators">
          <p>
            Your role may not read Trip pay. The server refuses this read regardless of what this
            screen draws.
          </p>
        </Notice>
      ) : null}

      {view.kind === "blocked" ? (
        <Notice tone={view.tone} headline={view.headline}>
          <p>{view.guidance}</p>
          <p>
            <strong>Server said:</strong> {view.serverMessage} <span className="font-mono">({view.code})</span>
          </p>
        </Notice>
      ) : null}

      {manual ? <ManualPayEntry manual={manual} /> : null}

      {view.kind === "unconfirmed" ? (
        <>
          <TripMoneyHeadline
            label={view.manual ? "Manual driver pay" : "Calculated driver pay"}
            amount={formatUSD(view.preview.calculation.driverPayCents)}
            note={view.manual
              ? "The server recalculated this Trip's split from the amount you entered. Nothing is owed until it is confirmed."
              : "Calculated by the server from the policy below. Nothing is owed until it is confirmed."}
          />
          <PolicyBreakdown preview={view.preview} />
        </>
      ) : null}

      {view.kind === "recorded" ? (
        <>
          <RecordedSummary preview={view.preview} record={view.record} />
          <PolicyBreakdown preview={view.preview} />
        </>
      ) : null}

      {history.voidedAt ? (
        <Notice tone="info" headline="A previous pay record was voided">
          <p>
            Most recent void: {instant(history.voidedAt)}. A voided record pays nothing and its
            funding loads were released.
          </p>
        </Notice>
      ) : null}

      {writeError ? (
        <Notice tone="danger" headline="The last pay action was refused">
          <p>
            {writeError.message}{" "}
            <span className="font-mono">({writeError.code ?? `http_${writeError.status}`})</span>
          </p>
        </Notice>
      ) : null}

      {mayWrite && (voidable || showConfirm) ? (
        <div className="flex flex-wrap items-center gap-2">
          {voidable ? (
            <Button variant="destructive" disabled={pending} onClick={onVoidRequest}>
              {voidLabel}
            </Button>
          ) : (
            <Button disabled={pending || !confirmable} onClick={onConfirm}>
              Confirm driver pay
            </Button>
          )}
          {view.kind === "recorded" && view.record.status !== "Confirmed" ? (
            <span className="text-xs text-muted-foreground">
              A draft record blocks new pay for this Trip; voiding it clears the slot.
            </span>
          ) : null}
          {view.kind === "awaiting_completion" ? (
            <span className="text-xs text-muted-foreground">
              Confirmation unlocks once office closeout completes this Trip.
            </span>
          ) : null}
          {view.kind === "blocked" && view.awaitingCompletion ? (
            <span className="text-xs text-muted-foreground">
              Confirmation unlocks once office closeout completes this Trip.
            </span>
          ) : null}
          {view.kind === "blocked" && !view.awaitingCompletion ? (
            <span className="text-xs text-muted-foreground">
              {manual
                ? "Enter the manual amount above and calculate it before confirming."
                : "Confirmation stays closed until the reason above is resolved."}
            </span>
          ) : null}
        </div>
      ) : null}

      {!mayWrite && (voidable || view.kind === "unconfirmed" || view.kind === "blocked") ? (
        <p className="text-xs text-muted-foreground">
          Confirming or voiding Trip pay is limited to administrators and accountants.
        </p>
      ) : null}
    </section>
  );
}
