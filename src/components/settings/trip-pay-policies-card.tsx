"use client";

/**
 * Settings → Trip Operations → Driver pay policies. Wires the actor's role, the
 * driver roster, and the server's policy list into the presentation panel, and
 * routes both writes through mutations that fan out `invalidateTripCaches`
 * (C-4) — a revision changes what every completed Trip's pay preview computes.
 *
 * The dollars an operator types cross to integer cents exactly once, in
 * `parseTripPolicyForm`, at this submit edge (C-5).
 */
import * as React from "react";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";
import { tripDriverPayFailure } from "@/lib/hooks/use-trip-compensation";
import {
  useEndTripCompensationPolicy,
  useReviseTripCompensationPolicy,
  useTripCompensationPolicies,
} from "@/lib/hooks/use-trip-compensation-policies";
import {
  EMPTY_TRIP_POLICY_FORM,
  groupTripPolicyRevisions,
  parseTripPolicyForm,
  type TripPolicyFormState,
} from "@/lib/trips/compensation-policy-form";
import { canViewTripPayPolicy, canWriteTripPayPolicy } from "@/lib/trips/permissions";
import {
  TripPayPolicyPanel,
  type TripPayPolicyEndTarget,
} from "./trip-pay-policy-panel";

export function TripPayPoliciesCard() {
  const { data: me } = useMe();
  const role = me?.role;
  const policies = useTripCompensationPolicies(
    role !== undefined && canViewTripPayPolicy(role)
  );
  // The roster only feeds the create form, so an unprivileged viewer never
  // fetches it.
  const drivers = useDrivers({ enabled: role !== undefined && canWriteTripPayPolicy(role) });
  const revise = useReviseTripCompensationPolicy();
  const endPolicy = useEndTripCompensationPolicy();
  const [form, setForm] = React.useState<TripPolicyFormState>(EMPTY_TRIP_POLICY_FORM);
  const [formOpen, setFormOpen] = React.useState(false);
  const [formError, setFormError] = React.useState<
    { field: keyof TripPolicyFormState; message: string } | null
  >(null);
  const [endTarget, setEndTarget] = React.useState<TripPayPolicyEndTarget | null>(null);

  const groups = groupTripPolicyRevisions(policies.data ?? [], new Date());
  const pending = revise.isPending || endPolicy.isPending;

  const submit = () => {
    // Read at SUBMIT (a browser-only event), never at render: the effective-from
    // day must resolve in the operator's own zone, and a server render would
    // otherwise bake the host's zone into the markup.
    const parsed = parseTripPolicyForm(form, Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (!parsed.ok) {
      setFormError({ field: parsed.field, message: parsed.message });
      return;
    }
    setFormError(null);
    revise.reset();
    revise.mutate(parsed.payload, {
      onSuccess: () => {
        setForm(EMPTY_TRIP_POLICY_FORM);
        setFormOpen(false);
      },
    });
  };

  return (
    <TripPayPolicyPanel
      role={role}
      loading={policies.isLoading}
      groups={groups}
      readFailure={tripDriverPayFailure(policies.error)}
      writeFailure={tripDriverPayFailure(revise.error ?? endPolicy.error)}
      drivers={drivers.data ?? []}
      form={form}
      formError={formError}
      formOpen={formOpen}
      pending={pending}
      endTarget={endTarget}
      onFormOpenChange={(open) => {
        // Never reopen the form showing the PREVIOUS attempt's refusal.
        if (open) revise.reset();
        setFormError(null);
        setFormOpen(open);
      }}
      onFormChange={(patch) => {
        setForm((current) => ({ ...current, ...patch }));
        setFormError(null);
      }}
      onSubmit={submit}
      onEndRequest={(target) => {
        endPolicy.reset();
        setEndTarget(target);
      }}
      onEndCancel={() => setEndTarget(null)}
      onEndConfirm={() => {
        if (!endTarget) return;
        endPolicy.mutate(
          { driverId: endTarget.driverId },
          { onSuccess: () => setEndTarget(null) }
        );
      }}
    />
  );
}
