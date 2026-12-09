"use client";

import * as React from "react";
import { Modal } from "antd";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Textarea } from "@/components/kit/textarea";
import type { Cents } from "@/lib/money";
import {
  evaluateTripCandidateForm,
  tripCandidateFormSummary,
  tripCandidateIssueFor,
  TRIP_CANDIDATE_LIVE_FIELDS,
  TRIP_CANDIDATE_NOTES_MAX,
  TRIP_CANDIDATE_REFERENCE_MAX,
  type TripCandidateDraft,
  type TripCandidateFormIssue,
} from "@/lib/trips/candidate-form";
import type { TripLocationSelection } from "@/lib/trips/location-search-contract";
import type { TripPlanningCandidateView } from "@/lib/trips/planning-candidate-contract";
import { tripDialogModalStyles } from "./trip-drawer-styles";
import { TripPlaceSearchField } from "./trip-place-search-field";

export type { TripCandidateDraft } from "@/lib/trips/candidate-form";

function initialLocation(
  candidate: TripPlanningCandidateView | null,
  endpoint: "pickup" | "delivery"
): TripLocationSelection | null {
  const location = candidate?.[endpoint];
  const receipt = candidate?.scenarioCandidate?.[endpoint];
  if (!location || !receipt) return null;
  return {
    name: location.name,
    address: location.address,
    city: location.city,
    state: location.state,
    postalCode: location.postalCode,
    locationType: location.locationType,
    latitude: location.latitude,
    longitude: location.longitude,
    storage: receipt.storage,
    receipt: receipt.receipt,
  };
}

function dollars(cents: Cents | null | undefined): string {
  return cents == null ? "" : (cents / 100).toFixed(2);
}

export function TripCandidateModal({
  open,
  candidate = null,
  onClose,
  onSave,
}: {
  open: boolean;
  candidate?: TripPlanningCandidateView | null;
  onClose: () => void;
  onSave: (draft: TripCandidateDraft) => Promise<void>;
}) {
  const [label, setLabel] = React.useState("");
  const [reference, setReference] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [pickup, setPickup] = React.useState<TripLocationSelection | null>(null);
  const [delivery, setDelivery] = React.useState<TripLocationSelection | null>(null);
  const [vehicleCount, setVehicleCount] = React.useState("1");
  const [gross, setGross] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const formId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    setLabel(candidate?.label ?? "");
    setReference(candidate?.reference ?? "");
    setNotes(candidate?.notes ?? "");
    setPickup(initialLocation(candidate, "pickup"));
    setDelivery(initialLocation(candidate, "delivery"));
    setVehicleCount(String(candidate?.capacityUnits ?? 1));
    setGross(dollars(candidate?.provisionalGrossCents));
    setSubmitted(false);
    setSaving(false);
    setSaveError(null);
  }, [candidate, open]);

  const evaluation = evaluateTripCandidateForm({
    label,
    reference,
    notes,
    pickup,
    delivery,
    vehicleCount,
    gross,
  });
  const issues: TripCandidateFormIssue[] = evaluation.ok ? [] : evaluation.issues;
  // Money and spot counts explain themselves while typing; everything else
  // stays quiet until a submit is attempted, then EVERY reason is rendered.
  const shownIssues = submitted
    ? issues
    : issues.filter(({ field }) => TRIP_CANDIDATE_LIVE_FIELDS.includes(field));
  const issueFor = (field: TripCandidateFormIssue["field"]) =>
    tripCandidateIssueFor(shownIssues, field);
  const summary = submitted ? tripCandidateFormSummary(issues) : null;
  const grossError = issueFor("trip-candidate-gross");
  const vehiclesError = issueFor("trip-candidate-vehicles");
  const labelError = issueFor("trip-candidate-label");
  const referenceError = issueFor("trip-candidate-reference");
  const notesError = issueFor("trip-candidate-notes");

  const close = () => {
    if (saving) return;
    onClose();
  };
  const save = async () => {
    setSubmitted(true);
    setSaveError(null);
    if (!evaluation.ok) {
      // Rendering the issues is the observable result of this click; the focus
      // move is only navigation on top of it.
      const invalidId = evaluation.issues[0].field;
      globalThis.document.getElementById(invalidId)?.focus();
      return;
    }
    setSaving(true);
    try {
      await onSave(evaluation.draft);
      onClose();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Couldn’t save this candidate.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={close}
      title={candidate ? "Edit planning candidate" : "Save outside freight"}
      width={760}
      centered
      destroyOnHidden
      mask={{ closable: !saving }}
      styles={tripDialogModalStyles}
      footer={(
        <div className="flex justify-end gap-2 pt-2">
          <Button size="lg" variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
          <Button type="submit" form={formId} size="lg" isLoading={saving}>
            {candidate ? "Save changes" : "Save candidate"}
          </Button>
        </div>
      )}
    >
      <p className="mb-5 max-w-2xl text-sm leading-6 text-muted-foreground">
        This planning record survives closing the Trip builder. It stays outside Billing and cannot enter execution until you deliberately create a booked load.
      </p>
      <form id={formId} className="grid gap-5 md:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        {summary ? (
          <div id="trip-candidate-form-error" role="alert" className="rounded-lg bg-error-bg px-3 py-3 md:col-span-2">
            <p className="text-xs font-black text-error">{summary}</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs font-semibold leading-5 text-error">
              {issues.map((issue) => <li key={issue.field}>{issue.message}</li>)}
            </ul>
          </div>
        ) : null}
        <label htmlFor="trip-candidate-label" className="text-xs font-bold text-foreground md:col-span-2">
          Candidate name
          <Input id="trip-candidate-label" name="candidateName" autoComplete="off" uiSize="lg" className="mt-1" value={label} maxLength={120} required placeholder="e.g., Central Dispatch · Dallas to Tulsa…" aria-invalid={Boolean(labelError)} aria-describedby={labelError ? "trip-candidate-label-error" : undefined} onChange={(event) => setLabel(event.target.value)} />
          {labelError ? <span id="trip-candidate-label-error" role="alert" className="mt-1.5 block text-xs text-error">{labelError}</span> : null}
        </label>
        <label htmlFor="trip-candidate-reference" className="text-xs font-bold text-foreground">
          Source reference <span className="font-normal text-muted-foreground">· optional</span>
          <Input id="trip-candidate-reference" name="candidateReference" autoComplete="off" uiSize="lg" className="mt-1" value={reference} maxLength={TRIP_CANDIDATE_REFERENCE_MAX} placeholder="Board post or contact reference…" aria-invalid={Boolean(referenceError)} aria-describedby={referenceError ? "trip-candidate-reference-error" : undefined} onChange={(event) => setReference(event.target.value)} />
          {referenceError ? <span id="trip-candidate-reference-error" role="alert" className="mt-1.5 block text-xs text-error">{referenceError}</span> : null}
        </label>
        <label htmlFor="trip-candidate-gross" className="text-xs font-bold text-foreground">
          Provisional gross revenue
          <Input id="trip-candidate-gross" name="provisionalGross" autoComplete="off" uiSize="lg" className="mt-1" inputMode="decimal" value={gross} placeholder="Enter dollars or leave blank…" aria-invalid={Boolean(grossError)} aria-describedby={grossError ? "trip-candidate-gross-error" : undefined} onChange={(event) => setGross(event.target.value)} />
          {grossError ? <span id="trip-candidate-gross-error" role="alert" className="mt-1.5 block text-xs text-error">{grossError}</span> : null}
        </label>
        <TripPlaceSearchField id="trip-candidate-pickup" label="Pickup" value={pickup} onChange={setPickup} required showRequiredError={submitted} issueMessage={issueFor("trip-candidate-pickup")} />
        <TripPlaceSearchField id="trip-candidate-delivery" label="Delivery" value={delivery} onChange={setDelivery} required showRequiredError={submitted} issueMessage={issueFor("trip-candidate-delivery")} />
        <label htmlFor="trip-candidate-vehicles" className="text-xs font-bold text-foreground">
          Trailer spots
          <Input id="trip-candidate-vehicles" name="vehicleCount" autoComplete="off" uiSize="lg" className="mt-1" type="number" inputMode="numeric" min={1} max={12} required value={vehicleCount} aria-invalid={Boolean(vehiclesError)} aria-describedby={vehiclesError ? "trip-candidate-vehicles-error" : undefined} onChange={(event) => setVehicleCount(event.target.value)} />
          {vehiclesError ? <span id="trip-candidate-vehicles-error" role="alert" className="mt-1.5 block text-xs text-error">{vehiclesError}</span> : null}
        </label>
        <label htmlFor="trip-candidate-notes" className="text-xs font-bold text-foreground md:col-span-2">
          Planning notes <span className="font-normal text-muted-foreground">· optional</span>
          <Textarea
            id="trip-candidate-notes"
            name="candidateNotes"
            className="mt-1 min-h-24 rounded-lg bg-background text-sm text-foreground"
            maxLength={TRIP_CANDIDATE_NOTES_MAX}
            value={notes}
            placeholder="Offer deadline, contact, pickup constraints, or why this freight might fit…"
            aria-invalid={Boolean(notesError)}
            aria-describedby={notesError ? "trip-candidate-notes-error" : undefined}
            onChange={(event) => setNotes(event.target.value)}
          />
          {notesError ? <span id="trip-candidate-notes-error" role="alert" className="mt-1.5 block text-xs text-error">{notesError}</span> : null}
        </label>
        {saveError ? <p role="alert" className="rounded-lg bg-error-bg px-3 py-3 text-xs font-semibold text-error md:col-span-2">{saveError}</p> : null}
      </form>
    </Modal>
  );
}
