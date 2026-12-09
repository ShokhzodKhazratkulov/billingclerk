"use client";

import * as React from "react";
import { Plus, Trash } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { useReplaceOrderVehicles } from "@/lib/hooks/use-order-vehicles";
import { RequestJsonError } from "@/lib/hooks/request-json";
import type { Load } from "@/lib/hooks/use-loads";
import { MAX_ORDER_VEHICLES, type VehicleDetailInput } from "@/lib/p6/vehicle-contract";

const EMPTY: VehicleDetailInput = {
  vehicleInfo: "",
  rawVin: "",
  vehicleType: "",
  vehicleColor: "",
  vehicleWeight: "",
  vehicleDimensions: "",
  vehicleLotNumber: "",
};

function rowsFromLoad(load: Load): VehicleDetailInput[] {
  const normalized = load.order?.vehicles
    .filter((vehicle) => vehicle.assignedLoadId === load.id)
    .map((vehicle) => ({
      id: vehicle.id,
      vehicleInfo: vehicle.vehicleInfo ?? "",
      rawVin: vehicle.rawVin ?? "",
      vehicleType: vehicle.vehicleType ?? "",
      vehicleColor: vehicle.vehicleColor ?? "",
      vehicleWeight: vehicle.vehicleWeight ?? "",
      vehicleDimensions: vehicle.vehicleDimensions ?? "",
      vehicleLotNumber: vehicle.vehicleLotNumber ?? "",
    }));
  return normalized?.length
    ? normalized
    : [{ ...EMPTY, vehicleInfo: load.vehicleInfo ?? "", rawVin: load.vin ?? "" }];
}

export function LoadVehicleEditor({ load, canEdit }: { load: Load; canEdit: boolean }) {
  const mutation = useReplaceOrderVehicles();
  const [vehicles, setVehicles] = React.useState<VehicleDetailInput[]>(() => rowsFromLoad(load));
  const [reason, setReason] = React.useState("");
  const [reasonRequired, setReasonRequired] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const reasonRef = React.useRef<HTMLInputElement>(null);
  const version = load.order?.updatedAt;

  React.useEffect(() => {
    if (dirty) return;
    setVehicles(rowsFromLoad(load));
  }, [dirty, load, version]);

  const update = (index: number, key: keyof VehicleDetailInput, value: string) => {
    if (!canEdit) return;
    setVehicles((current) => current.map((vehicle, row) =>
      row === index ? { ...vehicle, [key]: value } : vehicle
    ));
    setDirty(true);
  };
  const add = () => {
    if (!canEdit) return;
    if (vehicles.length >= MAX_ORDER_VEHICLES) return;
    setVehicles((current) => [...current, { ...EMPTY }]);
    setDirty(true);
  };
  const remove = (index: number) => {
    if (!canEdit) return;
    if (vehicles.length === 1) return;
    setVehicles((current) => current.filter((_, row) => row !== index));
    setDirty(true);
  };
  const save = () => {
    if (!canEdit) return;
    if (!load.orderId || !version) {
      toast.error("This load is not linked to a normalized Order yet.");
      return;
    }
    mutation.mutate({
      orderId: load.orderId,
      loadId: load.id,
      expectedOrderUpdatedAt: version,
      vehicles,
      reason: reason.trim() || null,
    }, {
      onSuccess: () => {
        setDirty(false);
        setReason("");
        setReasonRequired(false);
        toast.success("Vehicles saved.");
      },
      onError: (error) => {
        if (error instanceof RequestJsonError && error.code === "REASON_REQUIRED") {
          setReasonRequired(true);
          requestAnimationFrame(() => reasonRef.current?.focus());
        }
        toast.error(error.message);
      },
    });
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Vehicles</h3>
        <span className="text-xs text-muted-foreground">{vehicles.length}/{MAX_ORDER_VEHICLES}</span>
      </div>
      {vehicles.map((vehicle, index) => (
        <fieldset key={vehicle.id ?? `new-${index}`} className="rounded-lg border p-3 space-y-2">
          <legend className="px-1 text-xs font-semibold">Vehicle {index + 1}</legend>
          <div className="grid grid-cols-2 gap-2">
            <VehicleInput label="Year / make / model" value={vehicle.vehicleInfo} onChange={(value) => update(index, "vehicleInfo", value)} readOnly={!canEdit} wide />
            <VehicleInput label="VIN" value={vehicle.rawVin} onChange={(value) => update(index, "rawVin", value)} readOnly={!canEdit} wide mono maxLength={40} />
            <VehicleInput label="Type" value={vehicle.vehicleType} onChange={(value) => update(index, "vehicleType", value)} readOnly={!canEdit} />
            <VehicleInput label="Color" value={vehicle.vehicleColor} onChange={(value) => update(index, "vehicleColor", value)} readOnly={!canEdit} />
            <VehicleInput label="Weight" value={vehicle.vehicleWeight} onChange={(value) => update(index, "vehicleWeight", value)} readOnly={!canEdit} />
            <VehicleInput label="Dimensions" value={vehicle.vehicleDimensions} onChange={(value) => update(index, "vehicleDimensions", value)} readOnly={!canEdit} />
            <VehicleInput label="Lot number" value={vehicle.vehicleLotNumber} onChange={(value) => update(index, "vehicleLotNumber", value)} readOnly={!canEdit} wide />
          </div>
          {canEdit && vehicles.length > 1 && (
            <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => remove(index)}>
              <Trash className="size-4" /> Remove
            </Button>
          )}
        </fieldset>
      ))}
      {canEdit ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={add} disabled={vehicles.length >= MAX_ORDER_VEHICLES}>
            <Plus className="size-4" /> Add vehicle
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={save}
            disabled={!dirty || mutation.isPending || (reasonRequired && !reason.trim())}
          >
            {mutation.isPending ? "Saving…" : "Save vehicles"}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Vehicle details are read-only for your role.</p>
      )}
      {canEdit && dirty && (
        <label htmlFor="vehicle-correction-reason" className="block space-y-1">
          <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            {reasonRequired
              ? "Correction reason required to save"
              : "Correction reason (required after signed/invoiced/settled evidence)"}
          </span>
          <Input
            ref={reasonRef}
            id="vehicle-correction-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            placeholder="Why are these facts changing?"
            aria-invalid={reasonRequired && !reason.trim()}
            required={reasonRequired}
          />
        </label>
      )}
    </section>
  );
}

function VehicleInput({
  label,
  value,
  onChange,
  wide,
  mono,
  maxLength,
  readOnly,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  wide?: boolean;
  mono?: boolean;
  maxLength?: number;
  readOnly?: boolean;
}) {
  return (
    <label className={wide ? "col-span-2 space-y-1" : "space-y-1"}>
      <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      <Input value={value ?? ""} onChange={(event) => onChange(event.target.value)} maxLength={maxLength} readOnly={readOnly} className={mono ? "font-mono" : undefined} />
    </label>
  );
}
