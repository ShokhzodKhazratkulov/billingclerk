"use client";

/**
 * Dispatch FILTER BAR (P-DISPATCH.4) — a compact inline chip row under the triage
 * tabs, shared by the Table and the Board. Four facets: Driver, Dates, Broker, Lane
 * (origin/destination state). Each chip is a Radix Popover (the repo's unified
 * the shared Ant-backed kit adapter, same as dispatch-inline.tsx). Active selections show as
 * removable pills + a single Clear. All filtering is the pure predicate in
 * lib/dispatch-filters.ts over the loads the page already holds — no backend.
 *
 * Chrome (chip / checklist / date-preset popover / pill / clear-all) lives in
 * src/components/kit/filter-bar.tsx (antd migration plan §5 P2a) — the antd-
 * native sibling of src/components/ui/filter-bar.tsx (still used by
 * Billing/Customers/Settlements, out of this phase). This component's own
 * public props, behavior, and URL format (?f= JSON via lib/dispatch-filters)
 * are UNCHANGED by that swap.
 */
import * as React from "react";
import { cn } from "@/lib/utils";
import { KitButton } from "@/components/kit/button";
import {
  FilterBarRoot,
  FilterBarLabel,
  Chip,
  CheckList,
  DatePresetList,
  Pill,
  ActivePillRow,
  ClearAllButton,
} from "@/components/kit/filter-bar";
import {
  type DispatchFilters,
  type DateWindow,
  EMPTY_FILTERS,
  UNASSIGNED_DRIVER,
  hasActiveFilters,
  brokerOptions,
  stateOptions,
  type FilterableLoad,
} from "@/lib/dispatch-filters";

interface DriverLite { id: string; name: string }

const DATE_PRESETS: Array<{ kind: DateWindow["kind"]; label: string }> = [
  { kind: "any", label: "Any date" },
  { kind: "today", label: "Today" },
  { kind: "thisWeek", label: "This week" },
  { kind: "next7", label: "Next 7 days" },
  { kind: "overdue", label: "Overdue" },
  { kind: "late", label: "Late pickup or delivery" },
  { kind: "custom", label: "Custom range…" },
];

export function DispatchFilterBar({
  filters,
  onChange,
  loads,
  drivers,
  customerNames = [],
  showNeedsReview = false,
}: {
  filters: DispatchFilters;
  onChange: (next: DispatchFilters) => void;
  loads: FilterableLoad[];
  drivers: DriverLite[];
  // The broker directory (Customer names). Unions with the load names so the
  // broker filter lists every known broker, not only ones with current loads.
  customerNames?: string[];
  showNeedsReview?: boolean;
}) {
  const brokers = React.useMemo(() => brokerOptions(loads, customerNames), [loads, customerNames]);
  const states = React.useMemo(() => stateOptions(loads), [loads]);
  const driverNameById = React.useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of drivers) m[d.id] = d.name;
    return m;
  }, [drivers]);

  const set = (patch: Partial<DispatchFilters>) => onChange({ ...filters, ...patch });
  const toggle = (key: "driverIds" | "brokers" | "states", v: string) => {
    const cur = filters[key];
    set({ [key]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] } as Partial<DispatchFilters>);
  };

  const dateLabel = (() => {
    const w = filters.dateWindow;
    if (w.kind === "any") return "Dates";
    if (w.kind === "custom") return w.from || w.to ? `${w.from ?? "…"} → ${w.to ?? "…"}` : "Custom";
    return DATE_PRESETS.find((p) => p.kind === w.kind)?.label ?? "Dates";
  })();

  const active = hasActiveFilters(filters);

  return (
    <FilterBarRoot>
      <FilterBarLabel />

      {/* DRIVER */}
      <Chip label="Driver" count={filters.driverIds.length}>
        <CheckList
          query
          options={[
            { value: UNASSIGNED_DRIVER, label: "Unassigned" },
            ...drivers.map((d) => ({ value: d.id, label: d.name })),
          ]}
          selected={filters.driverIds}
          onToggle={(v) => toggle("driverIds", v)}
          onClear={filters.driverIds.length ? () => set({ driverIds: [] }) : undefined}
          empty="No drivers."
        />
      </Chip>

      {/* DATES */}
      <Chip label={dateLabel} active={filters.dateWindow.kind !== "any"}>
        <DatePresetList
          presets={DATE_PRESETS}
          activeKind={filters.dateWindow.kind}
          customKind="custom"
          onSelectPreset={(kind) => {
            if (kind === "custom") set({ dateWindow: { kind: "custom", from: null, to: null } });
            else set({ dateWindow: { kind } as DateWindow });
          }}
          customFrom={filters.dateWindow.kind === "custom" ? filters.dateWindow.from : undefined}
          customTo={filters.dateWindow.kind === "custom" ? filters.dateWindow.to : undefined}
          onCustomFromChange={(v) => set({ dateWindow: { ...(filters.dateWindow as Extract<DateWindow, { kind: "custom" }>), from: v || null } })}
          onCustomToChange={(v) => set({ dateWindow: { ...(filters.dateWindow as Extract<DateWindow, { kind: "custom" }>), to: v || null } })}
          fieldPicker={
            // Which date column the window applies to.
            <div className="mt-1 pt-2 border-t flex items-center gap-1">
              {(["pickupDate", "deliveryDate"] as const).map((f) => (
                <KitButton
                  key={f}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => set({ dateField: f })}
                  aria-pressed={filters.dateField === f}
                  className={cn(
                    "flex-1 h-7 rounded text-2xs font-medium transition-colors",
                    filters.dateField === f ? "bg-foreground text-background hover:bg-foreground" : "text-muted-foreground"
                  )}
                >
                  {f === "pickupDate" ? "Pickup" : "Delivery"}
                </KitButton>
              ))}
            </div>
          }
        />
      </Chip>

      {/* BROKER */}
      <Chip label="Broker" count={filters.brokers.length}>
        <CheckList
          query
          options={brokers.map((b) => ({ value: b, label: b }))}
          selected={filters.brokers}
          onToggle={(v) => toggle("brokers", v)}
          onClear={filters.brokers.length ? () => set({ brokers: [] }) : undefined}
          empty="No brokers in view."
        />
      </Chip>

      {/* LANE (state) */}
      <Chip label="Lane" count={filters.states.length}>
        <CheckList
          query
          options={states.map((s) => ({ value: s, label: s }))}
          selected={filters.states}
          onToggle={(v) => toggle("states", v)}
          onClear={filters.states.length ? () => set({ states: [] }) : undefined}
          empty="No states parsed from loads."
        />
      </Chip>

      {showNeedsReview && (
        <KitButton
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={filters.needsReviewOnly}
          onClick={() => set({ needsReviewOnly: !filters.needsReviewOnly })}
          className={cn(
            "h-8 rounded-full px-3 text-xs",
            filters.needsReviewOnly && "border-warning bg-warning-bg text-warning"
          )}
        >
          Needs review
        </KitButton>
      )}

      {active && <ClearAllButton onClear={() => onChange(EMPTY_FILTERS)} />}

      {/* Active selections as removable pills (the at-a-glance "what's filtered"). */}
      {active && (
        <ActivePillRow>
          {filters.driverIds.map((id) => (
            <Pill key={"d" + id} onRemove={() => toggle("driverIds", id)}>
              {id === UNASSIGNED_DRIVER ? "Unassigned" : (driverNameById[id] ?? "Driver")}
            </Pill>
          ))}
          {filters.dateWindow.kind !== "any" && (
            <Pill onRemove={() => set({ dateWindow: { kind: "any" } })}>
              {filters.dateField === "pickupDate" ? "Pickup" : "Delivery"}: {dateLabel}
            </Pill>
          )}
          {filters.brokers.map((b) => (
            <Pill key={"b" + b} onRemove={() => toggle("brokers", b)}>{b}</Pill>
          ))}
          {filters.states.map((s) => (
            <Pill key={"s" + s} onRemove={() => toggle("states", s)}>{s}</Pill>
          ))}
          {filters.needsReviewOnly && (
            <Pill onRemove={() => set({ needsReviewOnly: false })}>Needs review</Pill>
          )}
        </ActivePillRow>
      )}
    </FilterBarRoot>
  );
}
