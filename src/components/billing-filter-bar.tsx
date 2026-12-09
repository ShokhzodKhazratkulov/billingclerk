"use client";

/**
 * Billing FILTER BAR (P-BILLING.filters) — the Billing tab's field-filter
 * chip row, built from the SAME shared chrome dispatch-filter-bar.tsx uses
 * (src/components/ui/filter-bar.tsx). Five facets: Week, Status, Due date,
 * Broker, Driver. Composes WITH billing-view's existing search box (search
 * narrows by customerName/loadNumber text; these filters narrow by week/
 * status/date/broker/driver) — same two-stage composition dispatch uses for
 * its triage tab + field filters. All filtering is the pure predicate in
 * lib/billing-filters.ts over the loads the page already holds — no backend.
 */
import * as React from "react";
import { Button } from "@/components/kit/button";
import { cn } from "@/lib/utils";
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
  type BillingFilters,
  type DueDateWindow,
  EMPTY_BILLING_FILTERS,
  UNASSIGNED_DRIVER,
  INVOICE_STATUS_OPTIONS,
  hasActiveBillingFilters,
  billingBrokerOptions,
  billingWeekOptions,
  type FilterableBillingLoad,
} from "@/lib/billing-filters";
import { weekLabel } from "@/lib/billing-view-helpers";

interface DriverLite { id: string; name: string }

const DUE_DATE_PRESETS: Array<{ kind: DueDateWindow["kind"]; label: string }> = [
  { kind: "any", label: "Any due date" },
  { kind: "overdue", label: "Past due (1+)" },
  { kind: "overdue31", label: "Overdue (31+)" },
  { kind: "thisWeek", label: "This week" },
  { kind: "thisMonth", label: "This month" },
  { kind: "custom", label: "Custom range…" },
];

export function BillingFilterBar({
  filters,
  onChange,
  loads,
  drivers,
  customerNames = [],
}: {
  filters: BillingFilters;
  onChange: (next: BillingFilters) => void;
  loads: FilterableBillingLoad[];
  drivers: DriverLite[];
  // The broker directory (Customer names). Unions with the load names so the
  // broker filter lists every known broker, not only ones with current loads.
  customerNames?: string[];
}) {
  const brokers = React.useMemo(() => billingBrokerOptions(loads, customerNames), [loads, customerNames]);
  const weeks = React.useMemo(() => billingWeekOptions(loads), [loads]);
  const driverNameById = React.useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of drivers) m[d.id] = d.name;
    return m;
  }, [drivers]);

  const set = (patch: Partial<BillingFilters>) => onChange({ ...filters, ...patch });
  const toggle = (key: "invoiceStatuses" | "brokers" | "driverIds", v: string) => {
    const cur = filters[key];
    set({ [key]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] } as Partial<BillingFilters>);
  };
  const toggleWeek = (v: number) => {
    const cur = filters.weeks;
    set({ weeks: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };

  const dueDateLabel = (() => {
    const w = filters.dueDateWindow;
    if (w.kind === "any") return "Due date";
    if (w.kind === "custom") return w.from || w.to ? `${w.from ?? "…"} → ${w.to ?? "…"}` : "Custom";
    return DUE_DATE_PRESETS.find((p) => p.kind === w.kind)?.label ?? "Due date";
  })();

  const active = hasActiveBillingFilters(filters);

  return (
    <FilterBarRoot>
      <FilterBarLabel />

      {/* STATUS */}
      <Chip label="Status" count={filters.invoiceStatuses.length}>
        <CheckList
          options={INVOICE_STATUS_OPTIONS.map((s) => ({ value: s, label: s }))}
          selected={filters.invoiceStatuses}
          onToggle={(v) => toggle("invoiceStatuses", v)}
          onClear={filters.invoiceStatuses.length ? () => set({ invoiceStatuses: [] }) : undefined}
          empty="No statuses."
        />
      </Chip>

      {/* DUE DATE */}
      <Chip label={dueDateLabel} active={filters.dueDateWindow.kind !== "any"}>
        <DatePresetList
          presets={DUE_DATE_PRESETS}
          activeKind={filters.dueDateWindow.kind}
          customKind="custom"
          onSelectPreset={(kind) => {
            if (kind === "custom") set({ dueDateWindow: { kind: "custom", from: null, to: null } });
            else set({ dueDateWindow: { kind } as DueDateWindow });
          }}
          customFrom={filters.dueDateWindow.kind === "custom" ? filters.dueDateWindow.from : undefined}
          customTo={filters.dueDateWindow.kind === "custom" ? filters.dueDateWindow.to : undefined}
          onCustomFromChange={(v) => set({ dueDateWindow: { ...(filters.dueDateWindow as Extract<DueDateWindow, { kind: "custom" }>), from: v || null } })}
          onCustomToChange={(v) => set({ dueDateWindow: { ...(filters.dueDateWindow as Extract<DueDateWindow, { kind: "custom" }>), to: v || null } })}
        />
      </Chip>

      {/* WEEK — replaces the old Week COLUMN. Values are weekStartDayNumber
          buckets (the single bucketing authority); labels via weekLabel so a
          picked week reads the same "Jun 21, 2026 - Jun 27, 2026" range the
          old column cell rendered. */}
      <Chip label="Week" count={filters.weeks.length}>
        <CheckList
          options={weeks.map((w) => ({ value: String(w), label: weekLabel(w) }))}
          selected={filters.weeks.map(String)}
          onToggle={(v) => toggleWeek(Number(v))}
          onClear={filters.weeks.length ? () => set({ weeks: [] }) : undefined}
          empty="No weeks in view."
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

      <Button
        type="button"
        variant="outline"
        aria-pressed={filters.deliveredNotBilled}
        onClick={() => set({ deliveredNotBilled: !filters.deliveredNotBilled })}
        className={cn(
          "h-8 rounded-full px-3 text-xs",
          filters.deliveredNotBilled && "border-primary bg-primary/10 text-primary"
        )}
      >
        Delivered · not billed
      </Button>

      {active && <ClearAllButton onClear={() => onChange(EMPTY_BILLING_FILTERS)} />}

      {/* Active selections as removable pills (the at-a-glance "what's filtered"). */}
      {active && (
        <ActivePillRow>
          {filters.weeks.map((w) => (
            <Pill key={"w" + w} onRemove={() => toggleWeek(w)}>{weekLabel(w)}</Pill>
          ))}
          {filters.invoiceStatuses.map((s) => (
            <Pill key={"s" + s} onRemove={() => toggle("invoiceStatuses", s)}>{s}</Pill>
          ))}
          {filters.dueDateWindow.kind !== "any" && (
            <Pill onRemove={() => set({ dueDateWindow: { kind: "any" } })}>
              Due: {dueDateLabel}
            </Pill>
          )}
          {filters.brokers.map((b) => (
            <Pill key={"b" + b} onRemove={() => toggle("brokers", b)}>{b}</Pill>
          ))}
          {filters.driverIds.map((id) => (
            <Pill key={"d" + id} onRemove={() => toggle("driverIds", id)}>
              {id === UNASSIGNED_DRIVER ? "Unassigned" : (driverNameById[id] ?? "Driver")}
            </Pill>
          ))}
          {filters.deliveredNotBilled && (
            <Pill onRemove={() => set({ deliveredNotBilled: false })}>Delivered · not billed</Pill>
          )}
        </ActivePillRow>
      )}
    </FilterBarRoot>
  );
}
