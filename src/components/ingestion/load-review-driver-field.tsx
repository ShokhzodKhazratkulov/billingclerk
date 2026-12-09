"use client";

import Link from "next/link";
import { Controller, type Control } from "react-hook-form";
import { User } from "@/components/kit/icons";

import { Field, FieldControl, FieldLabel } from "@/components/kit/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { SectionHeader } from "@/components/section-header";
import { companyCutToDriverPay } from "@/lib/margin";
import type { Driver } from "@/lib/hooks/use-loads";
import type { LoadFormInput } from "@/lib/validation";

const NO_DRIVER = "__no_driver__";

export function LoadReviewDriverField({
  control,
  activeDrivers,
  error,
  onDriverChange,
}: {
  control: Control<LoadFormInput>;
  activeDrivers: Driver[];
  error?: string;
  onDriverChange: (driverId: string) => void;
}) {
  return (
    <div className="space-y-4">
      <SectionHeader
        icon={User}
        title="Driver assignment"
        subtitle="Pay uses the selected driver’s agreed share"
      />
      <Field error={error}>
        <FieldLabel>Driver</FieldLabel>
        <Controller
          name="driverId"
          control={control}
          render={({ field }) => (
            <Select
              name={field.name}
              value={field.value || NO_DRIVER}
              onValueChange={(value) => {
                const driverId = value === NO_DRIVER ? "" : value;
                field.onChange(driverId);
                onDriverChange(driverId);
              }}
            >
              <FieldControl>
                <SelectTrigger
                  ref={field.ref}
                  onBlur={field.onBlur}
                  className="h-11 w-full"
                  aria-label="Select driver"
                >
                  <SelectValue />
                </SelectTrigger>
              </FieldControl>
              <SelectContent>
                <SelectItem value={NO_DRIVER}>Select driver…</SelectItem>
                {activeDrivers.map((driver) => (
                  <SelectItem key={driver.id} value={driver.id}>
                    {driver.name} ({driver.type} · keeps{" "}
                    {companyCutToDriverPay(driver.marginPercent)}%)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </Field>
      {activeDrivers.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No active drivers yet —{" "}
          <Link
            href="/drivers"
            className="font-medium text-primary hover:underline"
          >
            add one in Drivers
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}
