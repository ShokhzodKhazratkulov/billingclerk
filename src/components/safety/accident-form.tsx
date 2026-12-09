"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { useConfirm } from "@/components/kit/confirm";
import { DatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { canAdjudicateAccidents } from "@/lib/accidents/permissions";
import type { AccidentRow } from "@/lib/accidents/register-view";
import {
  minimumCountsForCondition,
  needsDotRegisterIdentity,
  postAccidentTestRequiredByRule,
} from "@/lib/accidents/rules";
import {
  deriveSubjectsFromLoad,
  deriveSubjectsFromTrip,
  initialSubjectProvenance,
  markSubjectManual,
  type AccidentSubjectProvenance,
} from "@/lib/accidents/subject-derivation";
import {
  DRIVER_CONDITIONS,
  DRIVER_CONDITION_LABELS,
  PREVENTABILITIES,
  PREVENTABILITY_LABELS,
  type DriverCondition,
  type Preventability,
} from "@/lib/accidents/vocabulary";
import {
  accidentFactsSchema,
  stripAdjudication,
  type AccidentCreateInput,
} from "@/lib/accidents/validation";
import { localCalendarDay } from "@/lib/date-utils";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useDrivers, useLoads, type Load } from "@/lib/hooks/use-loads";
import { useTrips } from "@/lib/hooks/use-trips";
import {
  useCreateAccident,
  useUpdateAccident,
  type UpdateAccidentInput,
} from "@/lib/hooks/use-accidents";
import { accidentKey } from "@/lib/hooks/accident-keys";
import { useVersionedDraft } from "@/lib/hooks/use-versioned-draft";
import { AccidentTestTriage } from "./accident-test-triage";

const NONE = "__none__";

interface AccidentFormValues {
  occurredOn: string;
  occurredTime: string;
  state: string;
  city: string;
  locationNote: string;
  driverId: string | null;
  driverNameSnapshot: string;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  loadId: string | null;
  fatalities: number;
  injuries: number;
  towAway: boolean;
  hazmatRelease: boolean;
  driverCondition: DriverCondition;
  policeAgency: string;
  policeReportNumber: string;
  driverReceivedMovingTrafficCitationWithin32Hours: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  part382CoveredAndSafetySensitive: boolean | null;
  excludedActivityOnly: boolean | null;
  /** Admin policy tightening only; the regulatory rule is derived below. */
  policyDrugTestRequired: boolean;
  drugTestCompletedOn: string;
  preventability: Preventability | null;
  narrative: string;
}

function valuesFrom(
  accident?: AccidentRow,
  initialLoadId?: string | null,
  initialLoad?: Load
): AccidentFormValues {
  if (!accident) {
    return {
      occurredOn: localCalendarDay(),
      occurredTime: "",
      state: "",
      city: "",
      locationNote: "",
      driverId: initialLoad?.driverId ?? null,
      driverNameSnapshot: "",
      truckId: initialLoad?.truckId ?? null,
      trailerId: initialLoad?.trailerId ?? null,
      tripId: initialLoad?.tripId ?? null,
      loadId: initialLoadId ?? null,
      fatalities: 0,
      injuries: 0,
      towAway: false,
      hazmatRelease: false,
      driverCondition: "NoInjuries",
      policeAgency: "",
      policeReportNumber: "",
      driverReceivedMovingTrafficCitationWithin32Hours: false,
      operatedOnPublicRoadInCommerce: null,
      part382CoveredAndSafetySensitive: null,
      excludedActivityOnly: null,
      policyDrugTestRequired: false,
      drugTestCompletedOn: "",
      preventability: null,
      narrative: "",
    };
  }
  const ruleRequired = postAccidentTestRequiredByRule(accident);
  return {
    occurredOn: accident.occurredOn.slice(0, 10),
    occurredTime: accident.occurredTime ?? "",
    state: accident.state ?? "",
    city: accident.city ?? "",
    locationNote: accident.locationNote ?? "",
    driverId: accident.driverId,
    driverNameSnapshot: accident.driverNameSnapshot ?? "",
    truckId: accident.truckId,
    trailerId: accident.trailerId,
    tripId: accident.tripId,
    loadId: accident.loadId,
    fatalities: accident.fatalities,
    injuries: accident.injuries,
    towAway: accident.towAway,
    hazmatRelease: accident.hazmatRelease,
    driverCondition: accident.driverCondition,
    policeAgency: accident.policeAgency ?? "",
    policeReportNumber: accident.policeReportNumber ?? "",
    driverReceivedMovingTrafficCitationWithin32Hours:
      accident.driverReceivedMovingTrafficCitationWithin32Hours,
    operatedOnPublicRoadInCommerce:
      accident.operatedOnPublicRoadInCommerce,
    part382CoveredAndSafetySensitive:
      accident.part382CoveredAndSafetySensitive,
    excludedActivityOnly: accident.excludedActivityOnly,
    policyDrugTestRequired: accident.drugTestRequired && !ruleRequired,
    drugTestCompletedOn: accident.drugTestCompletedOn?.slice(0, 10) ?? "",
    preventability: accident.preventability,
    narrative: accident.narrative ?? "",
  };
}

function optional(value: string): string | null {
  return value.trim() || null;
}

export function AccidentForm({
  accident,
  role,
  initialLoadId,
  disabled = false,
  onCreated,
  onInteractionLockChange,
}: {
  accident?: AccidentRow;
  role: string | null | undefined;
  initialLoadId?: string | null;
  disabled?: boolean;
  onCreated?: (id: string) => void;
  onInteractionLockChange?: (locked: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const { data: drivers = [] } = useDrivers();
  const { data: fleet } = useFleet();
  const { data: trips = [] } = useTrips();
  const { data: loads = [] } = useLoads();
  const initialLoad = !accident && initialLoadId
    ? loads.find((load) => load.id === initialLoadId)
    : undefined;
  const serverValues = valuesFrom(accident, initialLoadId, initialLoad);
  const draft = useVersionedDraft(accident?.version ?? 0, serverValues);
  const form = draft.value;
  const [createRequestId, setCreateRequestId] = React.useState(() =>
    globalThis.crypto.randomUUID()
  );
  const [subjectProvenance, setSubjectProvenance] =
    React.useState<AccidentSubjectProvenance>(() =>
      initialSubjectProvenance(
      serverValues,
      accident ? "stored" : initialLoadId ? "load" : "blank"
      )
    );
  const selectedDriverName = drivers.find(
    (driver) => driver.id === form.driverId
  )?.name;
  const ruleFacts = {
    ...form,
    driverNameSnapshot:
      (selectedDriverName ?? form.driverNameSnapshot).trim() || null,
  };
  const canAdjudicate = canAdjudicateAccidents(role);
  const ruleRequiresTest = postAccidentTestRequiredByRule(ruleFacts);
  const effectiveDrugTestRequired =
    ruleRequiresTest || form.policyDrugTestRequired;

  const create = useCreateAccident({
    onSuccess: ({ accident: created }) => {
      queryClient.setQueryData(accidentKey(created.id), { accident: created });
      toast.success(`${created.accidentNumber} recorded`);
      setCreateRequestId(globalThis.crypto.randomUUID());
      onCreated?.(created.id);
    },
  });
  const update = useUpdateAccident(accident?.id ?? "", {
    onSuccess: ({ accident: saved }) => {
      queryClient.setQueryData(accidentKey(saved.id), { accident: saved });
      toast.success("Accident saved");
      draft.accept(saved.version, valuesFrom(saved));
    },
  });

  const revise = (
    updater: (current: AccidentFormValues) => AccidentFormValues
  ) => {
    draft.edit(updater);
  };

  const edit = <K extends keyof AccidentFormValues>(
    key: K,
    value: AccidentFormValues[K]
  ) => revise((current) => ({ ...current, [key]: value }));

  const editSubject = (
    key: keyof AccidentSubjectProvenance,
    value: string | null
  ) => {
    setSubjectProvenance(markSubjectManual(subjectProvenance, key));
    revise((current) => {
      const driver =
        key === "driverId" && value
          ? drivers.find((candidate) => candidate.id === value)
          : null;
      return {
        ...current,
        [key]: value,
        ...(driver ? { driverNameSnapshot: driver.name } : {}),
      };
    });
  };

  const pickLoad = async (id: string) => {
    const loadId = id === NONE ? null : id;
    const load = loads.find((candidate) => candidate.id === loadId);
    const refreshStoredSubjects = accident
      ? await confirm({
          title: "Refresh linked subjects from this load?",
          body: "Refresh replaces the driver, truck, trailer and trip with this load's current assignments. Keep current subjects preserves explicit or bobtail choices while changing only the load.",
          confirmLabel: "Refresh subjects",
          cancelLabel: "Keep current subjects",
          destructive: false,
        })
      : false;
    revise((current) => {
      if (accident && !refreshStoredSubjects) {
        setSubjectProvenance({
          driverId: "manual",
          truckId: "manual",
          trailerId: "manual",
          tripId: "manual",
        });
        return { ...current, loadId };
      }
      let source = subjectProvenance;
      if (refreshStoredSubjects) {
        source = {
          driverId: "load",
          truckId: "load",
          trailerId: "load",
          tripId: "load",
        };
      }
      const derived = deriveSubjectsFromLoad(
        current,
        source,
        loadId,
        load
          ? {
              driverId: load.driverId ?? null,
              truckId: load.truckId ?? null,
              trailerId: load.trailerId ?? null,
              tripId: load.tripId ?? null,
            }
          : null
      );
      setSubjectProvenance(derived.provenance);
      const driver = drivers.find(
        (candidate) => candidate.id === derived.values.driverId
      );
      const refreshDriverSnapshot =
        refreshStoredSubjects || derived.provenance.driverId !== "manual";
      return {
        ...derived.values,
        driverNameSnapshot:
          driver?.name ??
          (refreshDriverSnapshot ? "" : current.driverNameSnapshot),
      };
    });
  };

  const pickTrip = async (id: string) => {
    const tripId = id === NONE ? null : id;
    const trip = trips.find((candidate) => candidate.id === tripId);
    const refreshStoredSubjects = accident
      ? await confirm({
          title: "Refresh linked subjects from this trip?",
          body: "Refresh replaces the driver, truck and trailer with this trip's current assignments. Keep current subjects preserves explicit or bobtail choices while changing only the trip.",
          confirmLabel: "Refresh subjects",
          cancelLabel: "Keep current subjects",
          destructive: false,
        })
      : false;
    revise((current) => {
      if (accident && !refreshStoredSubjects) {
        setSubjectProvenance({
          ...subjectProvenance,
          driverId: "manual",
          truckId: "manual",
          trailerId: "manual",
          tripId: "manual",
        });
        return { ...current, tripId };
      }
      let source = subjectProvenance;
      if (refreshStoredSubjects) {
        source = {
          ...subjectProvenance,
          driverId: "trip",
          truckId: "trip",
          trailerId: "trip",
        };
      }
      const derived = deriveSubjectsFromTrip(
        current,
        source,
        tripId,
        trip ?? null
      );
      setSubjectProvenance(derived.provenance);
      const driver = drivers.find(
        (candidate) => candidate.id === derived.values.driverId
      );
      const refreshDriverSnapshot =
        refreshStoredSubjects || derived.provenance.driverId !== "manual";
      return {
        ...derived.values,
        driverNameSnapshot:
          driver?.name ??
          (refreshDriverSnapshot ? "" : current.driverNameSnapshot),
      };
    });
  };

  const pickCondition = (condition: DriverCondition) => {
    const minimum = minimumCountsForCondition(condition);
    revise((current) => ({
      ...current,
      driverCondition: condition,
      fatalities: Math.max(current.fatalities, minimum.fatalities),
      injuries: Math.max(current.injuries, minimum.injuries),
    }));
  };

  const selectedLoad = loads.find((load) => load.id === form.loadId);
  const cargo = (selectedLoad?.order?.vehicles ?? []).filter(
    (vehicle) => vehicle.assignedLoadId === selectedLoad?.id
  );
  const busy = create.isPending || update.isPending;
  const mutationError = create.error ?? update.error;

  React.useEffect(() => {
    onInteractionLockChange?.(draft.dirty || busy);
    return () => onInteractionLockChange?.(false);
  }, [busy, draft.dirty, onInteractionLockChange]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const candidate = {
      occurredOn: form.occurredOn,
      occurredTime: optional(form.occurredTime),
      state: optional(form.state),
      city: optional(form.city),
      locationNote: optional(form.locationNote),
      driverId: form.driverId,
      driverNameSnapshot: optional(form.driverNameSnapshot),
      truckId: form.truckId,
      trailerId: form.trailerId,
      tripId: form.tripId,
      loadId: form.loadId,
      fatalities: form.fatalities,
      injuries: form.injuries,
      towAway: form.towAway,
      hazmatRelease: form.hazmatRelease,
      driverCondition: form.driverCondition,
      policeAgency: optional(form.policeAgency),
      policeReportNumber: optional(form.policeReportNumber),
      driverReceivedMovingTrafficCitationWithin32Hours:
        form.driverReceivedMovingTrafficCitationWithin32Hours,
      operatedOnPublicRoadInCommerce:
        form.operatedOnPublicRoadInCommerce,
      part382CoveredAndSafetySensitive:
        form.part382CoveredAndSafetySensitive,
      excludedActivityOnly: form.excludedActivityOnly,
      narrative: optional(form.narrative),
      preventability: form.preventability,
      drugTestRequired: effectiveDrugTestRequired,
      drugTestCompletedOn: form.drugTestCompletedOn || null,
    };
    const parsed = accidentFactsSchema.safeParse(candidate);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Check the accident fields");
      return;
    }
    const allowed = stripAdjudication(
      parsed.data as Record<string, unknown>,
      role
    );
    if (accident) {
      update.mutate({
        ...(allowed as AccidentCreateInput),
        expectedVersion: draft.expectedVersion,
      } as UpdateAccidentInput);
    } else {
      create.mutate({ ...allowed, requestId: createRequestId } as AccidentCreateInput);
    }
  };

  const selection = (
    label: string,
    value: string | null,
    onChange: (value: string) => void,
    options: Array<{ id: string; label: string }>,
    fieldDisabled = false
  ) => (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled || busy || fieldDisabled}>
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder={`No ${label.toLowerCase()}`} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>None</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <form
      className="space-y-5"
      onSubmit={submit}
      onKeyDown={(event) => {
        // Ant commits a typed date with Enter, but the browser would also
        // implicitly activate this form's submit button on the same key.
        if (event.key === "Enter" && (event.target as HTMLElement).closest(".ant-picker")) {
          event.preventDefault();
        }
      }}
      data-testid="accident-form"
    >
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          When and where
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <Label htmlFor="accident-occurred-on">Date of accident</Label>
            <DatePicker id="accident-occurred-on" value={form.occurredOn} onChange={(value) => value && edit("occurredOn", value)} allowClear={false} disabled={disabled || busy} ariaLabel="Date of accident" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="accident-occurred-time">Time (local, HH:MM)</Label>
            <Input id="accident-occurred-time" value={form.occurredTime} onChange={(event) => edit("occurredTime", event.target.value)} placeholder="14:30" disabled={disabled || busy} />
          </div>
          <div className="grid gap-1.5"><Label htmlFor="accident-city">City or nearest town{needsDotRegisterIdentity(form) ? " (required)" : ""}</Label><Input id="accident-city" value={form.city} onChange={(event) => edit("city", event.target.value)} disabled={disabled || busy} /></div>
          <div className="grid gap-1.5"><Label htmlFor="accident-state">State{needsDotRegisterIdentity(form) ? " (required)" : ""}</Label><Input id="accident-state" value={form.state} onChange={(event) => edit("state", event.target.value)} disabled={disabled || busy} /></div>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="accident-location-note">Location details</Label><Input id="accident-location-note" value={form.locationNote} onChange={(event) => edit("locationNote", event.target.value)} disabled={disabled || busy} /></div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">People, equipment and work</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {selection("Driver", form.driverId, (value) => editSubject("driverId", value === NONE ? null : value), drivers.map((driver) => ({ id: driver.id, label: driver.name })))}
          {selection("Truck", form.truckId, (value) => editSubject("truckId", value === NONE ? null : value), (fleet?.trucks ?? []).map((truck) => ({ id: truck.id, label: truck.unitNumber })))}
          {selection("Trailer", form.trailerId, (value) => editSubject("trailerId", value === NONE ? null : value), (fleet?.trailers ?? []).map((trailer) => ({ id: trailer.id, label: trailer.unitNumber })))}
          {selection("Trip", form.tripId, (value) => void pickTrip(value), trips.map((trip) => ({ id: trip.id, label: trip.tripNumber })))}
          <div className="sm:col-span-2">
            {selection("Load", form.loadId, (value) => void pickLoad(value), loads.map((load) => ({ id: load.id, label: `${load.loadNumber ?? "Unnumbered load"} · ${load.customerName}` })))}
          </div>
        </div>
        {!form.driverId ? (
          <div className="grid gap-1.5 sm:max-w-md">
            <Label htmlFor="accident-driver-name-snapshot">
              Driver name on register
              {needsDotRegisterIdentity(form) ? " (required)" : ""}
            </Label>
            <Input
              id="accident-driver-name-snapshot"
              value={form.driverNameSnapshot}
              onChange={(event) => edit("driverNameSnapshot", event.target.value)}
              placeholder="Name as recorded at the time"
              disabled={disabled || busy}
            />
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            The selected driver&apos;s current name will be retained as an immutable register snapshot.
          </p>
        )}
        <div className="rounded-md border border-border bg-muted/30 p-3 text-sm" data-testid="accident-cargo-preview">
          <p className="font-medium">Cargo VIN snapshot to be recorded</p>
          {cargo.length ? (
            <ul className="mt-1 space-y-1 text-muted-foreground">
              {cargo.map((vehicle) => <li key={vehicle.id} className="font-mono text-xs">{vehicle.normalizedVin ?? vehicle.rawVin ?? vehicle.vehicleInfo ?? `Vehicle ${vehicle.position}`}</li>)}
            </ul>
          ) : <p className="mt-1 text-muted-foreground">Pick a load to preview its assigned vehicles.</p>}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Register facts</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-1.5"><Label htmlFor="accident-injuries">Injuries requiring treatment away from scene</Label><Input id="accident-injuries" type="number" min={0} max={1000} value={form.injuries} onChange={(event) => edit("injuries", Number(event.target.value))} disabled={disabled || busy} /></div>
          <div className="grid gap-1.5"><Label htmlFor="accident-fatalities">Fatalities</Label><Input id="accident-fatalities" type="number" min={0} max={1000} value={form.fatalities} onChange={(event) => edit("fatalities", Number(event.target.value))} disabled={disabled || busy} /></div>
          {selection("Driver condition", form.driverCondition, (value) => pickCondition(value as DriverCondition), DRIVER_CONDITIONS.map((condition) => ({ id: condition, label: DRIVER_CONDITION_LABELS[condition] })))}
        </div>
        <div className="flex flex-wrap gap-5 text-sm">
          <Checkbox id="accident-tow-away" checked={form.towAway} onCheckedChange={(value) => edit("towAway", value === true)} disabled={disabled || busy}>One or more motor vehicles had disabling damage requiring transport away by tow truck or another motor vehicle</Checkbox>
          <Checkbox id="accident-hazmat" checked={form.hazmatRelease} onCheckedChange={(value) => edit("hazmatRelease", value === true)} disabled={disabled || busy}>Hazardous materials released (excluding fuel tanks)</Checkbox>
          <Checkbox id="accident-citation" checked={form.driverReceivedMovingTrafficCitationWithin32Hours} onCheckedChange={(value) => edit("driverReceivedMovingTrafficCitationWithin32Hours", value === true)} disabled={disabled || busy}>The involved CMV driver received a State/local moving-traffic citation arising from the accident within 32 hours</Checkbox>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Police and adjudication</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1.5"><Label htmlFor="accident-police-agency">Police agency</Label><Input id="accident-police-agency" value={form.policeAgency} onChange={(event) => edit("policeAgency", event.target.value)} disabled={disabled || busy} /></div>
          <div className="grid gap-1.5"><Label htmlFor="accident-police-number">Police report #</Label><Input id="accident-police-number" value={form.policeReportNumber} onChange={(event) => edit("policeReportNumber", event.target.value)} disabled={disabled || busy} /></div>
          {selection("Preventability", form.preventability, (value) => edit("preventability", value === NONE ? null : value as Preventability), PREVENTABILITIES.map((value) => ({ id: value, label: PREVENTABILITY_LABELS[value] })), !canAdjudicate)}
        </div>
        <AccidentTestTriage
          facts={ruleFacts}
          policyRequired={form.policyDrugTestRequired}
          completedOn={form.drugTestCompletedOn}
          canAdjudicate={canAdjudicate}
          disabled={disabled || busy}
          onFactChange={(key, value) => edit(key, value)}
          onPolicyChange={(value) => edit("policyDrugTestRequired", value)}
          onCompletedChange={(value) => edit("drugTestCompletedOn", value)}
        />
      </section>

      <div className="grid gap-1.5"><Label htmlFor="accident-narrative">Narrative</Label><Textarea id="accident-narrative" rows={4} value={form.narrative} onChange={(event) => edit("narrative", event.target.value)} disabled={disabled || busy} /></div>
      {mutationError ? <p role="alert" className="text-sm text-danger">{mutationError.message}</p> : null}
      {!disabled ? <div className="flex justify-end"><Button type="submit" isLoading={busy} disabled={Boolean(accident) && !draft.dirty}>{accident ? "Save accident" : "Record accident"}</Button></div> : null}
    </form>
  );
}
