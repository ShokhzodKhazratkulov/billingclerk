"use client";

import type { Control, FieldErrors } from "react-hook-form";
import { Clock, MapPin } from "@/components/kit/icons";
import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import { SectionHeader } from "@/components/section-header";
import { ControlledLoadInput } from "@/components/ingestion/controlled-load-field";
import type { LoadFormInput } from "@/lib/validation";

export function LoadReviewRouteFields({
  control,
  errors,
}: {
  control: Control<LoadFormInput>;
  errors: FieldErrors<LoadFormInput>;
}) {
  return (
    <>
      <div className="space-y-4">
        <SectionHeader icon={MapPin} title="Logistics" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field error={errors.origin?.message}>
            <FieldLabel>Origin</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="origin" uiSize="lg" placeholder="Origin (City, ST)" />
            </FieldControl>
          </Field>
          <Field error={errors.destination?.message}>
            <FieldLabel>Destination</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="destination" uiSize="lg" placeholder="Dest (City, ST)" />
            </FieldControl>
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field error={errors.originAddress?.message}>
            <FieldLabel>Pickup address</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="originAddress" uiSize="lg" placeholder="Pickup street address" />
            </FieldControl>
          </Field>
          <Field error={errors.destinationAddress?.message}>
            <FieldLabel>Delivery address</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="destinationAddress" uiSize="lg" placeholder="Delivery street address" />
            </FieldControl>
          </Field>
        </div>
      </div>

      <div className="space-y-4">
        <SectionHeader icon={Clock} title="Schedule & Distance" subtitle="Powers on-time, cycle-time & RPM" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field error={errors.pickupDate?.message}>
            <FieldLabel>Pickup date</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="pickupDate" uiSize="lg" type="date" required />
            </FieldControl>
          </Field>
          <Field error={errors.deliveryDate?.message}>
            <FieldLabel>Delivery date</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="deliveryDate" uiSize="lg" type="date" />
            </FieldControl>
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field error={errors.promisedDeliveryDate?.message} description="If committed">
            <FieldLabel>Promised deliver-by</FieldLabel>
            <FieldControl>
              <ControlledLoadInput control={control} name="promisedDeliveryDate" uiSize="lg" type="date" />
            </FieldControl>
          </Field>
          <Field error={errors.distanceMiles?.message} description="If stated">
            <FieldLabel>Miles</FieldLabel>
            <FieldControl>
              <ControlledLoadInput
                control={control}
                name="distanceMiles"
                uiSize="lg"
                type="number"
                min={0}
                inputMode="numeric"
                placeholder="e.g. 1240"
              />
            </FieldControl>
          </Field>
        </div>
      </div>
    </>
  );
}
