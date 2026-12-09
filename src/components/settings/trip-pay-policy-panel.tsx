"use client";

/**
 * Presentation for Trip driver-pay policies (Settings → Trip Operations).
 *
 * Pure props in, markup out: no query, no mutation, no clock of its own. Every
 * rate is a server-returned integer-cents value rendered through `formatUSD`,
 * every refusal renders the server's verbatim sentence AND its code, and write
 * controls are drawn only for the roles the route grants — the route itself is
 * the enforcement (defect classes C-2 and C-5).
 */
import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { BlockSkeleton } from "@/components/kit/query-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { formatUSD } from "@/lib/money";
import {
  describeTripPolicyRate,
  EMPTY_TRIP_POLICY_FORM,
  TRIP_POLICY_BASIS_FIELDS,
  TRIP_POLICY_BASIS_HELP,
  TRIP_POLICY_BASIS_LABELS,
  TRIP_POLICY_RATE_LABELS,
  type TripPolicyDriverGroup,
  type TripPolicyFormState,
  type TripPolicyRateField,
  type TripPolicyRevisionState,
} from "@/lib/trips/compensation-policy-form";
import {
  formatDriverShareBps,
  type TripDriverPayFailure,
} from "@/lib/trips/compensation-view";
import { canWriteTripPayPolicy } from "@/lib/trips/permissions";
import { COMPENSATION_BASES, type CompensationBasis } from "@/lib/trips/vocabulary";

function instant(value: string | null): string {
  if (!value) return "open";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

const STATE_BADGE: Record<
  TripPolicyRevisionState,
  { label: string; variant: "success" | "info" | "neutral" }
> = {
  active: { label: "In force", variant: "success" },
  scheduled: { label: "Scheduled", variant: "info" },
  ended: { label: "Ended", variant: "neutral" },
};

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

/** The server's own words, always — never summarized into a friendlier lie. */
function ServerRefusal({ headline, failure }: { headline: string; failure: TripDriverPayFailure }) {
  return (
    <Notice tone="danger" headline={headline}>
      <p>
        <strong>Server said:</strong> {failure.message}{" "}
        <span className="font-mono">({failure.code ?? `http_${failure.status}`})</span>
      </p>
    </Notice>
  );
}

function RevisionRow({ group }: { group: TripPolicyDriverGroup }) {
  return (
    <li className="border-l-2 border-l-border-strong bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-bold text-foreground">{group.driverName}</p>
        <p className="text-xs text-muted-foreground">
          {group.revisions.length} revision{group.revisions.length === 1 ? "" : "s"}
        </p>
      </div>
      <ul className="mt-2 divide-y rounded-md border" aria-label={`Pay policy revisions for ${group.driverName}`}>
        {group.revisions.map(({ policy, state }) => (
          <li key={policy.id} className="flex flex-wrap items-start justify-between gap-3 px-3 py-2">
            <span className="min-w-0">
              <span className="block text-xs font-bold text-foreground">
                {TRIP_POLICY_BASIS_LABELS[policy.basis]}
              </span>
              <span className="block text-xs text-muted-foreground">
                {describeTripPolicyRate(policy, formatUSD, formatDriverShareBps)}
              </span>
              <span className="block text-xs text-muted-foreground">
                Effective {instant(policy.effectiveFrom)} → {instant(policy.effectiveTo)}
              </span>
            </span>
            <Badge variant={STATE_BADGE[state].variant}>{STATE_BADGE[state].label}</Badge>
          </li>
        ))}
      </ul>
    </li>
  );
}

function RateField({
  field,
  form,
  onFormChange,
}: {
  field: TripPolicyRateField;
  form: TripPolicyFormState;
  onFormChange: (patch: Partial<TripPolicyFormState>) => void;
}) {
  const inputId = `trip-policy-${field}`;
  const percent = field === "percentBps";
  const value = percent
    ? form.percent
    : field === "flatCents"
      ? form.flat
      : field === "perVehicleCents"
        ? form.perVehicle
        : field === "perMileCents"
          ? form.perMile
          : form.perStop;
  const patch = (next: string): Partial<TripPolicyFormState> =>
    percent
      ? { percent: next }
      : field === "flatCents"
        ? { flat: next }
        : field === "perVehicleCents"
          ? { perVehicle: next }
          : field === "perMileCents"
            ? { perMile: next }
            : { perStop: next };
  return (
    <label htmlFor={inputId} className="block text-xs font-semibold text-muted-foreground">
      {TRIP_POLICY_RATE_LABELS[field]} {percent ? "(percent)" : "(dollars)"}
      <Input
        id={inputId}
        className="mt-1"
        inputMode="decimal"
        placeholder={percent ? "27.5" : "1,250.50"}
        value={value}
        onChange={(event) => onFormChange(patch(event.target.value))}
      />
    </label>
  );
}

export interface TripPayPolicyEndTarget {
  driverId: string;
  driverName: string;
}

export interface TripPayPolicyPanelProps {
  role: string | undefined;
  loading: boolean;
  groups: TripPolicyDriverGroup[];
  /** GET refusal, rendered verbatim. */
  readFailure: TripDriverPayFailure | null;
  /** POST/DELETE refusal, rendered verbatim. */
  writeFailure: TripDriverPayFailure | null;
  drivers: readonly { id: string; name: string }[];
  form: TripPolicyFormState;
  formError: { field: keyof TripPolicyFormState; message: string } | null;
  formOpen: boolean;
  pending: boolean;
  endTarget: TripPayPolicyEndTarget | null;
  onFormOpenChange: (open: boolean) => void;
  onFormChange: (patch: Partial<TripPolicyFormState>) => void;
  onSubmit: () => void;
  onEndRequest: (target: TripPayPolicyEndTarget) => void;
  onEndCancel: () => void;
  onEndConfirm: () => void;
}

export function TripPayPolicyPanel({
  role,
  loading,
  groups,
  readFailure,
  writeFailure,
  drivers,
  form,
  formError,
  formOpen,
  pending,
  endTarget,
  onFormOpenChange,
  onFormChange,
  onSubmit,
  onEndRequest,
  onEndCancel,
  onEndConfirm,
}: TripPayPolicyPanelProps) {
  // POST and DELETE run requireRole(["admin"]) (plus the owner bypass). Drawing
  // a control a dispatcher or accountant would only be 403'd on is worse than
  // saying who may act.
  const mayWrite = canWriteTripPayPolicy(role);
  const basisFields = TRIP_POLICY_BASIS_FIELDS[form.basis] ?? [];
  return (
    <section className="space-y-4" aria-label="Trip driver pay policies">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 className="text-xs font-bold uppercase tracking-[0.14em] text-foreground">
            Driver pay policies
          </h4>
          <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
            A Trip-scoped policy decides what a driver earns on trip-executed loads; the driver
            margin keeps governing Direct loads, and the two are never mixed. Revisions are
            effective-dated and immutable — saving a new one closes the current window instead of
            rewriting history.
          </p>
        </div>
        {mayWrite && !formOpen ? (
          <Button variant="outline" disabled={pending} onClick={() => onFormOpenChange(true)}>
            New pay policy revision
          </Button>
        ) : null}
      </div>

      {readFailure ? (
        <ServerRefusal headline="Trip pay policies could not be loaded" failure={readFailure} />
      ) : null}
      {writeFailure ? (
        <ServerRefusal headline="The last pay policy change was refused" failure={writeFailure} />
      ) : null}

      {loading ? <BlockSkeleton className="h-24" /> : null}

      {!loading && !readFailure && groups.length === 0 ? (
        <Notice tone="info" headline="No Trip pay policy exists yet">
          <p>
            Until a driver has a Trip-scoped policy effective on the completion date, the server
            refuses that Trip&apos;s pay with <span className="font-mono">
              trip_compensation_policy_not_found
            </span>{" "}
            and the Financial tab can only take a manual amount. The Direct-load margin is never
            substituted.
          </p>
        </Notice>
      ) : null}

      {groups.length > 0 ? (
        <ul className="space-y-3">
          {groups.map((group) => (
            <React.Fragment key={group.driverId}>
              <RevisionRow group={group} />
              {mayWrite && group.activePolicyId && endTarget?.driverId !== group.driverId ? (
                <li className="flex justify-end">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={pending}
                    onClick={() => onEndRequest({ driverId: group.driverId, driverName: group.driverName })}
                  >
                    End {group.driverName}&apos;s policy
                  </Button>
                </li>
              ) : null}
              {mayWrite && endTarget?.driverId === group.driverId ? (
                <li className="border-l-4 border-l-danger bg-danger-bg/30 px-4 py-3">
                  <p className="text-sm font-bold text-foreground">
                    End the policy in force for {group.driverName}?
                  </p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    The current revision is closed as of now. Trips completing after that have NO
                    Trip pay policy, so their pay is refused until a new revision exists or someone
                    enters a manual amount. Already-confirmed pay is untouched.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button variant="destructive" disabled={pending} onClick={onEndConfirm}>
                      End this pay policy
                    </Button>
                    <Button variant="ghost" disabled={pending} onClick={onEndCancel}>
                      Keep it
                    </Button>
                  </div>
                </li>
              ) : null}
            </React.Fragment>
          ))}
        </ul>
      ) : null}

      {mayWrite && formOpen ? (
        <div className="space-y-3 border-l-4 border-l-primary bg-card px-4 py-3">
          <p className="text-sm font-bold text-foreground">New effective-dated revision</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {/* A Select is NOT a labelable control: its trigger is a composite
                combobox whose option list lives in a body portal, so wrapping
                it in <label> only forwards stray synthetic clicks into the
                combobox input. The accessible name rides `aria-label`, exactly
                as settlement-policy-card.tsx does. `|| null` (never
                `|| undefined`) keeps the control CONTROLLED while empty, so a
                reset form actually clears the trigger. */}
            <div className="block text-xs font-semibold text-muted-foreground">
              <span id="trip-policy-driver-label">Driver</span>
              <Select
                value={form.driverId || null}
                onValueChange={(driverId) => onFormChange({ driverId })}
              >
                <SelectTrigger id="trip-policy-driver" className="mt-1 w-full" aria-label="Policy driver">
                  <SelectValue placeholder="Choose a driver" />
                </SelectTrigger>
                <SelectContent>
                  {drivers.map((driver) => (
                    <SelectItem key={driver.id} value={driver.id}>
                      {driver.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="block text-xs font-semibold text-muted-foreground">
              <span id="trip-policy-basis-label">Pay basis</span>
              <Select
                value={form.basis}
                onValueChange={(basis) => onFormChange({ basis: basis as CompensationBasis })}
              >
                <SelectTrigger id="trip-policy-basis" className="mt-1 w-full" aria-label="Pay basis">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {COMPENSATION_BASES.map((basis) => (
                    <SelectItem key={basis} value={basis}>
                      {TRIP_POLICY_BASIS_LABELS[basis]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {TRIP_POLICY_BASIS_HELP[form.basis]}
          </p>
          {basisFields.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {basisFields.map((field) => (
                <RateField key={field} field={field} form={form} onFormChange={onFormChange} />
              ))}
            </div>
          ) : null}
          <label htmlFor="trip-policy-effective" className="block text-xs font-semibold text-muted-foreground">
            Effective from (optional)
            <KitDatePicker
              id="trip-policy-effective"
              className="mt-1 w-full"
              ariaLabel="Policy effective from"
              value={form.effectiveDay}
              onChange={(effectiveDay) => onFormChange({ effectiveDay: effectiveDay ?? "" })}
            />
          </label>
          <p className="text-xs leading-5 text-muted-foreground">
            Leave the date empty to start the revision now. It may not start before the current
            revision&apos;s window, and the server refuses an earlier date outright. The day is read
            in your own time zone.
          </p>
          <p className="text-xs leading-5 text-muted-foreground">
            <strong>A past date reprices work already done:</strong> any Trip that completed on or
            after it whose pay is not yet confirmed will be calculated at this new rate. Pay already
            confirmed keeps the amount it stored.
          </p>
          {formError ? (
            <p role="alert" className="text-xs font-semibold text-danger">
              {formError.message}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} onClick={onSubmit}>
              Save revision
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                onFormChange(EMPTY_TRIP_POLICY_FORM);
                onFormOpenChange(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {!mayWrite ? (
        <p className="text-xs text-muted-foreground">
          Creating, revising, or ending a Trip pay policy is limited to owners and administrators.
        </p>
      ) : null}
    </section>
  );
}
