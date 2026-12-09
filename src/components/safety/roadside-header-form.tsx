"use client";

/**
 * The inspection HEADER form (SAF-5) — create and edit share one component.
 * It owns only field state and markup; every decision it defers: the wire
 * shape is validation.ts's (the server re-validates), the freeze is
 * actions.ts's (the parent passes `disabled` + `disabledReason`), the
 * subject labels are human identifiers (driver name, unit number, trip/load
 * number — never a cuid, C-63). In edit mode only CHANGED keys are sent, so
 * two tabs editing different fields never clobber each other (D-4).
 */
import { useState } from "react";
import { Select as AntdSelect } from "antd";
import { Button } from "@/components/kit/button";
import { DatePicker } from "@/components/kit/date-picker";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { toDayStringUTC } from "@/lib/date-utils";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useTrips } from "@/lib/hooks/use-trips";
import { useSearch } from "@/lib/hooks/use-search";
import { ROADSIDE_LEVELS, ROADSIDE_LEVEL_LABELS, levelRequiresDriver } from "@/lib/roadside/vocabulary";
import type { RoadsideInspectionDetail } from "@/lib/hooks/use-roadside";

export interface HeaderFormValues {
  reportNumber: string;
  inspectionDate: string;
  inspectionTime: string;
  level: string;
  state: string;
  city: string;
  locationNote: string;
  driverId: string;
  coDriverId: string;
  truckId: string;
  trailerId: string;
  tripId: string;
  loadId: string;
}

type SubjectKey = "driverId" | "coDriverId" | "truckId" | "trailerId" | "tripId" | "loadId";
export type HeaderSubjectOptions = Partial<Record<SubjectKey, { id: string; label: string }>>;

const EMPTY: HeaderFormValues = {
  reportNumber: "", inspectionDate: "", inspectionTime: "", level: "1", state: "", city: "", locationNote: "",
  driverId: "", coDriverId: "", truckId: "", trailerId: "", tripId: "", loadId: "",
};

export function headerValuesFrom(i: RoadsideInspectionDetail["inspection"]): HeaderFormValues {
  return {
    reportNumber: i.reportNumber,
    inspectionDate: toDayStringUTC(new Date(i.inspectionDate)),
    inspectionTime: i.inspectionTime ?? "",
    level: String(i.level),
    state: i.state ?? "",
    city: i.city ?? "",
    locationNote: i.locationNote ?? "",
    driverId: i.driverId ?? "",
    coDriverId: i.coDriverId ?? "",
    truckId: i.truckId ?? "",
    trailerId: i.trailerId ?? "",
    tripId: i.tripId ?? "",
    loadId: i.loadId ?? "",
  };
}

/** The detail endpoint already joins the selected subjects. Keep those labels
 * readable while picker queries are disabled (certified/archived/readonly),
 * and while an editable picker's first bounded search is still in flight. */
export function headerSubjectOptionsFrom(
  i: RoadsideInspectionDetail["inspection"]
): HeaderSubjectOptions {
  return {
    ...(i.driver ? { driverId: { id: i.driver.id, label: i.driver.name } } : {}),
    ...(i.coDriver ? { coDriverId: { id: i.coDriver.id, label: i.coDriver.name } } : {}),
    ...(i.truck ? { truckId: { id: i.truck.id, label: i.truck.unitNumber } } : {}),
    ...(i.trailer ? { trailerId: { id: i.trailer.id, label: i.trailer.unitNumber } } : {}),
    ...(i.trip ? { tripId: { id: i.trip.id, label: i.trip.tripNumber } } : {}),
    ...(i.load ? { loadId: { id: i.load.id, label: i.load.loadNumber ?? i.load.customerName } } : {}),
  };
}

/** Form values -> the wire body. "" means null for every optional field. */
function toWire(v: HeaderFormValues): Record<string, unknown> {
  const opt = (s: string) => (s.trim() === "" ? null : s.trim());
  return {
    reportNumber: v.reportNumber.trim(),
    inspectionDate: v.inspectionDate,
    inspectionTime: opt(v.inspectionTime),
    level: Number(v.level),
    state: opt(v.state),
    city: opt(v.city),
    locationNote: opt(v.locationNote),
    driverId: opt(v.driverId),
    coDriverId: opt(v.coDriverId),
    truckId: opt(v.truckId),
    trailerId: opt(v.trailerId),
    tripId: opt(v.tripId),
    loadId: opt(v.loadId),
  };
}

export function RoadsideHeaderForm({
  initial,
  initialSubjects,
  mode,
  disabled = false,
  disabledReason = null,
  busy = false,
  onSubmit,
}: {
  initial?: HeaderFormValues;
  initialSubjects?: HeaderSubjectOptions;
  mode: "create" | "edit";
  disabled?: boolean;
  disabledReason?: string | null;
  busy?: boolean;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const [form, setForm] = useState<HeaderFormValues>(initial ?? EMPTY);
  const [loadPickerOpen, setLoadPickerOpen] = useState(false);
  const [loadQuery, setLoadQuery] = useState("");
  const { data: drivers = [] } = useDrivers({ enabled: !disabled });
  const { data: fleet } = useFleet({ enabled: !disabled });
  const { data: trips = [] } = useTrips({}, { enabled: !disabled });
  const { results: searchResults, pending: loadSearchPending } = useSearch(
    loadQuery,
    loadPickerOpen && !disabled
  );
  const set = (key: keyof HeaderFormValues) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const needsDriver = levelRequiresDriver(Number(form.level));
  const canSubmit = !disabled && !busy && form.reportNumber.trim() !== "" && form.inspectionDate !== "" && (!needsDriver || form.driverId !== "");

  const submit = () => {
    const wire = toWire(form);
    if (mode === "create" || !initial) return onSubmit(wire);
    const base = toWire(initial);
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(wire)) {
      if (wire[key] !== base[key]) patch[key] = wire[key];
    }
    if (Object.keys(patch).length > 0) onSubmit(patch);
  };

  // `name` is the STABLE accessible name (the e2e journey and screen readers
  // key on it); `label` is the visible caption, which may carry "(required)".
  const picker = (name: string, label: string, key: SubjectKey, options: { id: string; label: string }[], placeholder: string) => {
    const selected = initialSubjects?.[key];
    const merged = selected && !options.some((option) => option.id === selected.id)
      ? [selected, ...options]
      : options;
    return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Select value={form[key]} onValueChange={set(key)} disabled={disabled}>
        <FieldControl>
          <SelectTrigger aria-label={name}>
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
        </FieldControl>
        <SelectContent>
          <SelectItem value="">— none —</SelectItem>
          {merged.map((o) => (
            <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
    );
  };
  const driverOptions = drivers.map((d) => ({ id: d.id, label: d.name }));
  const selectedLoad = initialSubjects?.loadId;
  const loadOptions = [
    ...(selectedLoad ? [{ value: selectedLoad.id, label: selectedLoad.label }] : []),
    ...searchResults.loads
      .filter((load) => load.id !== selectedLoad?.id)
      .map((load) => ({
        value: load.id,
        label: load.loadNumber ?? load.customerName,
      })),
  ];

  return (
    <div className="space-y-3" data-testid="roadside-header-form">
      <div className="grid grid-cols-2 gap-3">
        <Field>
          <FieldLabel>Report number</FieldLabel>
          <FieldControl>
            <Input aria-label="Report number" value={form.reportNumber} disabled={disabled} onChange={(e) => set("reportNumber")(e.target.value)} />
          </FieldControl>
        </Field>
        <Field>
          <FieldLabel>Level</FieldLabel>
          <Select value={form.level} onValueChange={set("level")} disabled={disabled}>
            <FieldControl>
              <SelectTrigger aria-label="Level"><SelectValue /></SelectTrigger>
            </FieldControl>
            <SelectContent>
              {ROADSIDE_LEVELS.map((l) => (
                <SelectItem key={l} value={String(l)}>{ROADSIDE_LEVEL_LABELS[l]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel>Inspection date</FieldLabel>
          <DatePicker value={form.inspectionDate || undefined} onChange={(v) => set("inspectionDate")(v ?? "")} ariaLabel="Inspection date" disabled={disabled} allowClear={false} />
        </Field>
        <Field>
          <FieldLabel>Time (as written)</FieldLabel>
          <FieldControl>
            <Input aria-label="Time (as written)" placeholder="HH:MM" value={form.inspectionTime} disabled={disabled} onChange={(e) => set("inspectionTime")(e.target.value)} />
          </FieldControl>
        </Field>
        {picker("Driver", needsDriver ? "Driver (required)" : "Driver", "driverId", driverOptions, "Select a driver")}
        {picker("Co-driver", "Co-driver", "coDriverId", driverOptions, "None")}
        {picker("Power unit", "Power unit", "truckId", (fleet?.trucks ?? []).map((t) => ({ id: t.id, label: t.unitNumber })), "None")}
        {picker("Trailer", "Trailer", "trailerId", (fleet?.trailers ?? []).map((t) => ({ id: t.id, label: t.unitNumber })), "None")}
        {picker("Trip", "Trip", "tripId", trips.map((t) => ({ id: t.id, label: t.tripNumber })), "None")}
        <Field>
          <FieldLabel>Load</FieldLabel>
          <AntdSelect<string>
            aria-label="Load"
            className="w-full"
            value={form.loadId || null}
            options={loadOptions}
            disabled={disabled}
            allowClear
            showSearch
            filterOption={false}
            onSearch={setLoadQuery}
            onOpenChange={(open) => {
              setLoadPickerOpen(open);
              if (!open) setLoadQuery("");
            }}
            onChange={(value) => {
              setLoadQuery("");
              set("loadId")(value ?? "");
            }}
            placeholder="Search load number or broker"
            notFoundContent={
              loadSearchPending
                ? "Searching…"
                : loadQuery.trim()
                  ? "No matching loads"
                  : "Type a load number or broker"
            }
          />
        </Field>
        <Field>
          <FieldLabel>City</FieldLabel>
          <FieldControl><Input aria-label="City" value={form.city} disabled={disabled} onChange={(e) => set("city")(e.target.value)} /></FieldControl>
        </Field>
        <Field>
          <FieldLabel>State</FieldLabel>
          <FieldControl><Input aria-label="State" value={form.state} disabled={disabled} onChange={(e) => set("state")(e.target.value)} /></FieldControl>
        </Field>
      </div>
      <Field>
        <FieldLabel>Location note</FieldLabel>
        <FieldControl><Textarea aria-label="Location note" rows={2} value={form.locationNote} disabled={disabled} onChange={(e) => set("locationNote")(e.target.value)} /></FieldControl>
      </Field>
      {disabled && disabledReason ? <p className="text-xs text-muted-foreground">{disabledReason}</p> : null}
      {!disabled && (
        <div className="flex justify-end">
          <Button size="sm" onClick={submit} disabled={!canSubmit} isLoading={busy}>
            {mode === "create" ? "Save inspection" : "Save changes"}
          </Button>
        </div>
      )}
    </div>
  );
}
