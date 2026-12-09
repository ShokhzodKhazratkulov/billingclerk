"use client";

import * as React from "react";
import { Plus, Trash } from "@/components/kit/icons";
import {
  useFieldArray,
  type Control,
  type FieldErrors,
} from "react-hook-form";
import { KitButton } from "@/components/kit/button";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { ControlledLoadInput } from "@/components/ingestion/controlled-load-field";
import { normalizeVinInput, VIN_MAXLENGTH } from "@/lib/form-format";
import { MAX_ORDER_VEHICLES } from "@/lib/p6/vehicle-contract";
import type { LoadFormInput } from "@/lib/validation";

const EMPTY_VEHICLE = {
  vehicleInfo: "",
  rawVin: "",
  vehicleType: "",
  vehicleColor: "",
  vehicleWeight: "",
  vehicleDimensions: "",
  vehicleLotNumber: "",
};

export function VehicleFields({
  control,
  errors,
}: {
  control: Control<LoadFormInput>;
  errors: FieldErrors<LoadFormInput>;
}) {
  const { fields, append, remove } = useFieldArray({ control, name: "vehicles" });

  const addVehicle = () => {
    if (fields.length >= MAX_ORDER_VEHICLES) return;
    append(EMPTY_VEHICLE);
  };
  const removeVehicle = (index: number) => {
    if (fields.length <= 1) return;
    remove(index);
  };

  return (
    <div className="space-y-4">
      {fields.map((field, index) => {
        const rowErrors = errors.vehicles?.[index];
        return (
          <fieldset key={field.id} className="rounded-lg border border-border p-3 space-y-3">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">
              Vehicle {index + 1}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field error={rowErrors?.vehicleInfo?.message} className="sm:col-span-2">
                <FieldLabel>Year / make / model</FieldLabel>
                <FieldControl>
                  <ControlledLoadInput control={control} name={`vehicles.${index}.vehicleInfo`} uiSize="lg" placeholder="2023 Toyota Camry" />
                </FieldControl>
              </Field>
              <Field error={rowErrors?.rawVin?.message} className="sm:col-span-2">
                <FieldLabel>VIN</FieldLabel>
                <FieldControl>
                  <ControlledLoadInput
                    control={control}
                    name={`vehicles.${index}.rawVin`}
                    uiSize="lg"
                    className="font-mono"
                    placeholder="VIN (full or partial)"
                    maxLength={VIN_MAXLENGTH}
                    normalize={normalizeVinInput}
                  />
                </FieldControl>
              </Field>
              <Field error={rowErrors?.vehicleType?.message}>
                <FieldLabel>Type</FieldLabel>
                <FieldControl><ControlledLoadInput control={control} name={`vehicles.${index}.vehicleType`} placeholder="Sedan" /></FieldControl>
              </Field>
              <Field error={rowErrors?.vehicleColor?.message}>
                <FieldLabel>Color</FieldLabel>
                <FieldControl><ControlledLoadInput control={control} name={`vehicles.${index}.vehicleColor`} placeholder="Black" /></FieldControl>
              </Field>
              <Field error={rowErrors?.vehicleWeight?.message}>
                <FieldLabel>Weight</FieldLabel>
                <FieldControl><ControlledLoadInput control={control} name={`vehicles.${index}.vehicleWeight`} placeholder="3,400 lb" /></FieldControl>
              </Field>
              <Field error={rowErrors?.vehicleDimensions?.message}>
                <FieldLabel>Dimensions</FieldLabel>
                <FieldControl><ControlledLoadInput control={control} name={`vehicles.${index}.vehicleDimensions`} placeholder="L × W × H" /></FieldControl>
              </Field>
              <Field error={rowErrors?.vehicleLotNumber?.message} className="sm:col-span-2">
                <FieldLabel>Lot number</FieldLabel>
                <FieldControl><ControlledLoadInput control={control} name={`vehicles.${index}.vehicleLotNumber`} placeholder="Optional lot/reference" /></FieldControl>
              </Field>
            </div>
            {fields.length > 1 && (
              <KitButton type="button" variant="ghost" size="sm" onClick={() => removeVehicle(index)} className="text-destructive">
                <Trash className="size-4" /> Remove vehicle
              </KitButton>
            )}
          </fieldset>
        );
      })}
      <KitButton type="button" variant="outline" onClick={addVehicle} disabled={fields.length >= MAX_ORDER_VEHICLES}>
        <Plus className="size-4" /> Add vehicle
      </KitButton>
      <p className="text-xs text-muted-foreground">
        {fields.length} of {MAX_ORDER_VEHICLES} vehicles · this count drives cars/load and $/car.
      </p>
    </div>
  );
}
