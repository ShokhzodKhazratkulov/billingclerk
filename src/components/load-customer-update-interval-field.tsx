"use client";

import { Label } from "@/components/kit/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  CUSTOMER_UPDATE_INTERVAL_OPTIONS,
  type CustomerUpdateFormState,
} from "@/components/load-customer-updates-state";

export function CustomerUpdateIntervalField({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: CustomerUpdateFormState["intervalMinutes"];
  disabled: boolean;
  onChange: (value: CustomerUpdateFormState["intervalMinutes"]) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Send Interval</Label>
      <Select
        name="intervalMinutes"
        value={String(value)}
        disabled={disabled}
        onValueChange={(nextValue) =>
          onChange(
            Number(nextValue) as CustomerUpdateFormState["intervalMinutes"]
          )
        }
      >
        <SelectTrigger id={id} className="h-9 w-full min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CUSTOMER_UPDATE_INTERVAL_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={String(option.value)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
