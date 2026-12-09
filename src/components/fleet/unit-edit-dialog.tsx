"use client";

/**
 * Edit a unit's fields (FLT-9). Same shape as fleet-create-dialog: a
 * controlled draft, ONE safeParse at submit against the kind's strict patch
 * schema (fleet/validation.ts — shared verbatim with the route, so the form
 * cannot drift from what PATCH accepts), and only the CHANGED keys travel.
 * A cleared optional text/number is sent as null (the column is nullable); a
 * cleared required number is simply not sent. The server owns the refusals
 * this form cannot pre-empt (a live unit number/VIN conflict, a retired unit,
 * the org-level fleet-assets switch) — surfaced verbatim through
 * fleetRefusalMessage, never second-guessed.
 *
 * C-8: zod-only modules and kit/antd components; no server import.
 */
import * as React from "react";
import { Modal, Select as AntdSelect, Checkbox as AntdCheckbox } from "antd";
import { Input } from "@/components/kit/input";
import { KitButton } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { TRAILER_STATUSES, TRAILER_TYPES, TRUCK_OWNERSHIP_TYPES, TRUCK_STATUSES } from "@/lib/fleet-vocabulary";
import { unitPatchSchemaFor } from "@/lib/fleet/validation";
import { fleetRefusalMessage } from "@/lib/fleet/refusal-message";
import { useUpdateFleetUnit, type FleetUnitDetail, type FleetUnitPatch } from "@/lib/hooks/use-fleet-units";

const LABEL_CLASS = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

type Draft = Record<string, string | boolean>;

function initialDraft(detail: FleetUnitDetail): Draft {
  const u = detail.unit;
  const base: Draft = {
    unitNumber: u.unitNumber,
    vin: u.vin ?? "",
    year: u.year === null ? "" : String(u.year),
    make: u.make ?? "",
    model: u.model ?? "",
    licensePlate: u.licensePlate ?? "",
    plateState: u.plateState ?? "",
    status: u.status,
  };
  if (detail.kind === "truck") {
    return { ...base, ownershipType: detail.unit.ownershipType ?? "", odometer: detail.unit.odometer === null ? "" : String(detail.unit.odometer) };
  }
  return {
    ...base,
    trailerType: detail.unit.trailerType,
    nominalVehicleCapacity: String(detail.unit.nominalVehicleCapacity),
    maxCargoWeightLbs: detail.unit.maxCargoWeightLbs === null ? "" : String(detail.unit.maxCargoWeightLbs),
    enclosed: detail.unit.enclosed,
    inoperableCapable: detail.unit.inoperableCapable,
  };
}

const TEXT_KEYS = ["unitNumber", "vin", "make", "model", "licensePlate", "plateState", "ownershipType", "trailerType", "status"] as const;
const NULLABLE_NUMBER_KEYS = ["year", "odometer", "maxCargoWeightLbs"] as const;
const REQUIRED_NUMBER_KEYS = ["nominalVehicleCapacity"] as const;
const BOOLEAN_KEYS = ["enclosed", "inoperableCapable"] as const;

/** Only the keys whose value differs from the initial draft travel. */
function buildPatch(initial: Draft, draft: Draft): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of TEXT_KEYS) {
    if (!(key in draft) || draft[key] === initial[key]) continue;
    const value = String(draft[key]).trim();
    patch[key] = value === "" ? null : value;
  }
  for (const key of NULLABLE_NUMBER_KEYS) {
    if (!(key in draft) || draft[key] === initial[key]) continue;
    const value = String(draft[key]).trim();
    patch[key] = value === "" ? null : Number(value);
  }
  for (const key of REQUIRED_NUMBER_KEYS) {
    if (!(key in draft) || draft[key] === initial[key]) continue;
    const value = String(draft[key]).trim();
    if (value !== "") patch[key] = Number(value);
  }
  for (const key of BOOLEAN_KEYS) {
    if (key in draft && draft[key] !== initial[key]) patch[key] = draft[key];
  }
  return patch;
}

export function UnitEditDialog({ detail, open, onClose }: { detail: FleetUnitDetail; open: boolean; onClose: () => void }) {
  const initial = React.useMemo(() => initialDraft(detail), [detail]);
  const [draft, setDraft] = React.useState<Draft>(initial);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { setDraft(initial); setError(null); }, [initial, open]);
  const set = (key: string) => (value: string | boolean) => setDraft((d) => ({ ...d, [key]: value }));
  const base = React.useId();
  const id = (k: string) => `${base}-${k}`;
  const kind = detail.kind;

  const update = useUpdateFleetUnit(kind, detail.unit.id, {
    onSuccess: () => { toast.success("Saved"); onClose(); },
    onError: (e) => setError(fleetRefusalMessage(e)),
  });

  const submit = () => {
    setError(null);
    const patch = buildPatch(initial, draft);
    const parsed = unitPatchSchemaFor(kind).safeParse(patch);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields above."); return; }
    update.mutate(parsed.data as FleetUnitPatch);
  };

  const text = (key: string, label: string, extra: Partial<React.ComponentProps<typeof Input>> = {}) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id(key)} className={LABEL_CLASS}>{label}</label>
      <Input id={id(key)} value={String(draft[key] ?? "")} onChange={(e) => set(key)(e.target.value)} {...extra} />
    </div>
  );
  const select = (key: string, label: string, options: readonly string[], allowClear = false) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id(key)} className={LABEL_CLASS}>{label}</label>
      <AntdSelect
        id={id(key)}
        value={String(draft[key] ?? "") || undefined}
        onChange={(v) => set(key)(v ?? "")}
        allowClear={allowClear}
        className="h-9"
        options={options.map((o) => ({ value: o, label: o }))}
      />
    </div>
  );

  return (
    <Modal
      title={`Edit ${kind === "truck" ? "truck" : "trailer"} ${detail.unit.unitNumber}`}
      open={open}
      onCancel={onClose}
      width={560}
      destroyOnHidden
      keyboard={false}
      wrapProps={{ onKeyDown: (event: React.KeyboardEvent) => { if (event.key !== "Escape") return; event.stopPropagation(); onClose(); } }}
      footer={[
        <KitButton key="cancel" variant="outline" onClick={onClose}>Cancel</KitButton>,
        <KitButton key="save" onClick={submit} isLoading={update.isPending}>Save</KitButton>,
      ]}
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          {text("unitNumber", "Unit number")}
          {select("status", "Status", kind === "truck" ? TRUCK_STATUSES : TRAILER_STATUSES)}
        </div>
        <div className="grid grid-cols-3 gap-3">
          {text("year", "Year", { type: "number", min: 1900, max: 2100 })}
          {text("make", "Make")}
          {text("model", "Model")}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {text("licensePlate", "Plate")}
          {text("plateState", "Plate state", { maxLength: 2, placeholder: "TX" })}
        </div>
        {kind === "truck" ? (
          <div className="grid grid-cols-2 gap-3">
            {select("ownershipType", "Ownership", TRUCK_OWNERSHIP_TYPES, true)}
            {text("odometer", "Odometer (miles)", { type: "number", min: 0 })}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-3">
              {select("trailerType", "Type", TRAILER_TYPES)}
              {text("nominalVehicleCapacity", "Capacity (cars)", { type: "number", min: 1, max: 20 })}
              {text("maxCargoWeightLbs", "Max cargo (lb)", { type: "number", min: 1 })}
            </div>
            <div className="flex items-center gap-6">
              <span className="flex items-center gap-2">
                <AntdCheckbox id={id("enclosed")} checked={Boolean(draft.enclosed)} onChange={(e) => set("enclosed")(e.target.checked)} />
                <label htmlFor={id("enclosed")} className="text-sm">Enclosed</label>
              </span>
              <span className="flex items-center gap-2">
                <AntdCheckbox id={id("inoperableCapable")} checked={Boolean(draft.inoperableCapable)} onChange={(e) => set("inoperableCapable")(e.target.checked)} />
                <label htmlFor={id("inoperableCapable")} className="text-sm">Can carry inoperable vehicles</label>
              </span>
            </div>
          </>
        )}
        {text("vin", "VIN", { className: "font-mono", placeholder: "As printed on the unit" })}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    </Modal>
  );
}
