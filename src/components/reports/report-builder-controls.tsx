"use client";

/**
 * Presentational sub-controls of the report builder (P5 LOC split from
 * reports/page.tsx — real extraction, not a pin bump). No state lives here.
 */
import React from "react";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { DatePicker } from "@/components/kit/date-picker";
import { cn } from "@/lib/utils";
import type { ReportField } from "@/lib/report-fields";

/** One labeled group of field checkboxes + a per-group select/deselect toggle. */
export const FieldGroup: React.FC<{
  title: string;
  fields: ReportField[];
  selected: Set<string>;
  allOn: boolean;
  onToggleField: (key: string) => void;
  onToggleGroup: () => void;
}> = ({ title, fields, selected, allOn, onToggleField, onToggleGroup }) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</span>
      <Button onClick={onToggleGroup} variant="ghost" className="h-auto p-0 text-2xs text-primary hover:bg-transparent hover:underline">
        {allOn ? "Clear" : "All"}
      </Button>
    </div>
    <div className="space-y-1.5">
      {fields.map((f) => (
        <Checkbox
          key={f.key}
          checked={selected.has(f.key)}
          onCheckedChange={() => onToggleField(f.key)}
          className="flex items-center text-sm cursor-pointer select-none"
        >
          <span className="text-foreground">{f.label}</span>
        </Checkbox>
      ))}
    </div>
  </div>
);

/** A from/to pair of date pickers for one date dimension. */
export const DateRange: React.FC<{
  label: string;
  from: string;
  to: string;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
}> = ({ label, from, to, onFrom, onTo }) => (
  <div className="space-y-1.5">
    <span className="text-xs font-medium text-muted-foreground">{label} date</span>
    {/* Stack the from/to pickers on mobile so each gets full card width instead
        of two truncated triggers side-by-side; the inline "to" only shows when
        they're on one row. */}
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <DatePicker value={from || undefined} onChange={(v) => onFrom(v ?? "")} ariaLabel={`${label} from`} />
      <span className="hidden sm:inline text-muted-foreground text-xs">to</span>
      <DatePicker value={to || undefined} onChange={(v) => onTo(v ?? "")} ariaLabel={`${label} to`} />
    </div>
  </div>
);

/** A multi-select rendered as toggleable chips (a friendlier multi <select>). */
export const StatusChips: React.FC<{
  label: string;
  options: readonly string[];
  selected: string[];
  onToggle: (value: string) => void;
}> = ({ label, options, selected, onToggle }) => (
  <div className="space-y-1.5">
    <span className="text-xs font-medium text-muted-foreground">{label}</span>
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const on = selected.includes(opt);
        return (
          <Button
            key={opt}
            onClick={() => onToggle(opt)}
            variant={on ? "default" : "outline"}
            className={cn(
              "h-auto rounded-md px-2 py-1 text-xs font-medium",
              !on && "border-input text-muted-foreground"
            )}
          >
            {opt}
          </Button>
        );
      })}
    </div>
  </div>
);
