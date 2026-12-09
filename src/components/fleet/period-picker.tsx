"use client";

/**
 * The period control shared by /fleet Performance and a unit's Performance
 * tab: five presets plus a custom inclusive day range. The resolved range is
 * what the hooks key on; the preset is a convenience, never sent.
 */
import { DatePicker } from "@/components/kit/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { PERIOD_PRESET_LABELS, PERIOD_PRESETS, resolvePeriod, type DayRange, type PeriodPreset } from "@/lib/fleet/economics-derive";

export type PeriodChoice = PeriodPreset | "custom";
export interface PeriodState { choice: PeriodChoice; custom: DayRange }

export function initialPeriod(preset: PeriodPreset = "this-month"): PeriodState {
  return { choice: preset, custom: resolvePeriod(preset) };
}
export function rangeOf(state: PeriodState): DayRange {
  return state.choice === "custom" ? state.custom : resolvePeriod(state.choice);
}

export function PeriodPicker({ value, onChange }: { value: PeriodState; onChange: (next: PeriodState) => void }) {
  const range = rangeOf(value);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Select value={value.choice} onValueChange={(v) => onChange({ choice: v as PeriodChoice, custom: v === "custom" ? range : value.custom })}>
        <SelectTrigger className="w-[180px]" aria-label="Period"><SelectValue /></SelectTrigger>
        <SelectContent>
          {PERIOD_PRESETS.map((p) => <SelectItem key={p} value={p}>{PERIOD_PRESET_LABELS[p]}</SelectItem>)}
          <SelectItem value="custom">Custom range</SelectItem>
        </SelectContent>
      </Select>
      {value.choice === "custom" ? (
        <>
          <DatePicker value={value.custom.from} onChange={(v) => { if (v) onChange({ ...value, custom: { ...value.custom, from: v } }); }} ariaLabel="From" />
          <DatePicker value={value.custom.to} onChange={(v) => { if (v) onChange({ ...value, custom: { ...value.custom, to: v } }); }} ariaLabel="To" />
        </>
      ) : (
        <span className="pb-2 text-xs text-muted-foreground tabular-nums">{range.from} → {range.to}</span>
      )}
    </div>
  );
}
