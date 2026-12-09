"use client";

/**
 * antd migration plan §5 P2a — the antd-native FILTER BAR chrome. Same public
 * shape (component names, props, chip/pill UX) as the pre-migration filter
 * bar. All current feature families consume this shared Ant-backed version.
 *
 * Chrome only: no predicate logic, no facet knowledge — a caller composes
 * this with its own `lib/*-filters.ts` predicate module and wires state up
 * itself, exactly like the radix version (dispatch-filter-bar.tsx's own
 * public props/behavior/URL format are UNCHANGED by this swap).
 *
 * Exports mirror ui/filter-bar.tsx 1:1:
 *   FilterBarRoot / FilterBarLabel — the flex-wrap row + "Filters" label.
 *   Chip        — a kit button opening the shared anchored, named Ant dialog.
 *   CheckList   — a searchable multi-select check list (antd Checkbox rows).
 *   DatePresetList — preset rows + optional custom-range kit/date-picker
 *                 inputs, generic over the caller's own preset union.
 *   Pill / ActivePillRow / ClearAllButton — unchanged UX, kit/button-backed.
 */
import * as React from "react";
import { Checkbox as AntdCheckbox } from "antd";
import { CaretDown, Check, X, FunnelSimple } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { KitButton } from "@/components/kit/button";
import { KitDatePicker } from "@/components/kit/date-picker";
import { Input } from "@/components/kit/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/kit/popover";

export function FilterBarRoot({ children }: { children: React.ReactNode }) {
  return (
    <div role="group" aria-label="Filters" className="flex items-center gap-2 flex-wrap">
      {children}
    </div>
  );
}

export function FilterBarLabel({ children = "Filters" }: { children?: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
      <FunnelSimple className="w-3.5 h-3.5" weight="bold" /> {children}
    </span>
  );
}

/** A filter chip opens an anchored, non-modal named dialog. */
export function Chip({
  label,
  count,
  active,
  children,
}: {
  label: string;
  count?: number;
  active?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const on = active || (count ?? 0) > 0;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <KitButton
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={on}
          className={cn(
            "gap-2 px-2.5 text-xs font-medium",
            on ? "bg-foreground/5 border-border-strong text-foreground" : "text-muted-foreground border-border"
          )}
        >
          {label}
          {(count ?? 0) > 0 && (
            <span className="min-w-4 h-4 px-1 inline-flex items-center justify-center rounded-full bg-foreground text-background text-3xs font-semibold tabular-nums">{count}</span>
          )}
          <CaretDown className="w-3 h-3 opacity-60" weight="bold" />
        </KitButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        aria-label={`Filter: ${label}`}
        className="w-auto min-w-72 max-w-[calc(100vw-2rem)] p-2"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** One popover row, check on the active item. `danger` tints a destructive
 *  action (e.g. "Clear selection") red. */
export function PopRow({
  children,
  selected,
  danger,
  onSelect,
}: {
  children: React.ReactNode;
  selected?: boolean;
  danger?: boolean;
  onSelect: () => void;
}) {
  return (
    <KitButton
      type="button"
      variant="ghost"
      onClick={onSelect}
      className={cn(
        "w-full flex items-center gap-2 rounded-md px-2.5 h-9 text-sm text-left hover:bg-muted cursor-pointer transition-colors",
        danger && "text-destructive"
      )}
    >
      <span className="w-4 shrink-0">{selected && <Check className="w-4 h-4" weight="bold" />}</span>
      <span className="flex-1 min-w-0 truncate">{children}</span>
    </KitButton>
  );
}

/** A searchable multi-select check list. Rows use antd Checkbox so the
 *  checked state reads with the app's antd theme tokens; row click still
 *  toggles the whole row (not just the checkbox hit-target), matching the
 *  radix version's click-anywhere-on-row behavior. */
export function CheckList({
  options,
  selected,
  onToggle,
  onClear,
  empty,
  query,
}: {
  options: Array<{ value: string; label: string }>;
  selected: string[];
  onToggle: (v: string) => void;
  onClear?: () => void;
  empty: string;
  query?: boolean;
}) {
  const [q, setQ] = React.useState("");
  const filtered = React.useMemo(
    () => (q ? options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())) : options),
    [options, q]
  );
  return (
    <div className="w-60 p-1.5">
      {query && (
        <Input
          autoFocus
          uiSize="sm"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search…"
          className="w-full h-8 px-2.5 mb-1 bg-transparent border-b text-sm outline-none placeholder:text-muted-foreground"
        />
      )}
      <div className="max-h-64 overflow-y-auto">
        {onClear && (
          <PopRow onSelect={onClear} danger>Clear selection</PopRow>
        )}
        {filtered.length === 0 ? (
          <p className="text-xs text-muted-foreground px-2.5 py-3 text-center">{empty}</p>
        ) : (
          filtered.map((o) => (
            <AntdCheckbox
              key={o.value}
              checked={selected.includes(o.value)}
              onChange={() => onToggle(o.value)}
              className="!flex w-full items-center rounded-md px-2.5 h-9 text-sm text-left hover:bg-muted cursor-pointer transition-colors"
            >
              <span className="flex-1 min-w-0 truncate">{o.label}</span>
            </AntdCheckbox>
          ))
        )}
      </div>
    </div>
  );
}

/** A labeled single-day date input, backed by the antd DatePicker adapter
 *  (BD-12, day-string in/out). Used by DatePresetList's custom-range rows. */
export function DateInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-2 px-1">
      <span className="text-2xs text-muted-foreground w-10">{label}</span>
      <KitDatePicker
        value={value || undefined}
        onChange={(v) => onChange(v ?? "")}
        placeholder="Select date"
        ariaLabel={label}
        size="small"
      />
    </div>
  );
}

/** A removable active-filter pill. */
export function Pill({ children, onRemove }: { children: React.ReactNode; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-2 h-7 pl-2.5 pr-1.5 rounded-full bg-foreground/5 border text-2xs font-medium text-foreground">
      {children}
      <KitButton
        type="button"
        size="icon-xs"
        variant="ghost"
        onClick={onRemove}
        className="size-4 rounded-full p-0 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        aria-label="Remove filter"
      >
        <X className="w-3 h-3" weight="bold" />
      </KitButton>
    </span>
  );
}

/** The "✕ Clear" affordance shown once any facet is active. */
export function ClearAllButton({ onClear }: { onClear: () => void }) {
  return (
    <KitButton
      type="button"
      variant="ghost"
      size="sm"
      onClick={onClear}
      className="gap-2 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
    >
      <X className="w-3.5 h-3.5" weight="bold" /> Clear
    </KitButton>
  );
}

/** The active-pill row wrapper — `basis-full` so it wraps onto its own line
 *  under the chip row, exactly as the radix version. */
export function ActivePillRow({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center gap-1.5 flex-wrap basis-full mt-0.5">{children}</div>;
}

// ─── Generic date-preset popover content ───────────────────────────────────

export interface DatePresetOption<K extends string> {
  kind: K;
  label: string;
}

export function DatePresetList<K extends string>({
  presets,
  activeKind,
  customKind,
  onSelectPreset,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  fieldPicker,
}: {
  presets: ReadonlyArray<DatePresetOption<K>>;
  activeKind: K;
  customKind: K;
  onSelectPreset: (kind: K) => void;
  customFrom?: string | null;
  customTo?: string | null;
  onCustomFromChange?: (v: string) => void;
  onCustomToChange?: (v: string) => void;
  fieldPicker?: React.ReactNode;
}) {
  return (
    <div className="p-1 w-56">
      {presets.map((p) => (
        <PopRow key={p.kind} selected={activeKind === p.kind} onSelect={() => onSelectPreset(p.kind)}>
          {p.label}
        </PopRow>
      ))}
      {activeKind === customKind && onCustomFromChange && onCustomToChange && (
        <div className="mt-1 pt-2 border-t space-y-2">
          <DateInput label="From" value={customFrom ?? ""} onChange={onCustomFromChange} />
          <DateInput label="To" value={customTo ?? ""} onChange={onCustomToChange} />
        </div>
      )}
      {fieldPicker}
    </div>
  );
}
