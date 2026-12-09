"use client";

import { KitButton } from "@/components/kit/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/kit/popover";
import { BillingKpiStrip } from "@/components/kpi/register-kpi-strips";
import type { LoadLike } from "@/lib/dashboard-metrics";

/** Preserve the billing pipeline's own money authorities without placing a
 * second set of summary cards between the filters and the ledger. */
export function BillingSummaryPopover({ loads, filtered, disabled }: {
  loads: LoadLike[];
  filtered: boolean;
  disabled: boolean;
}) {
  return <Popover>
    <PopoverTrigger asChild>
      <KitButton size="sm" variant="outline" disabled={disabled}>Summary</KitButton>
    </PopoverTrigger>
    <PopoverContent aria-label="Billing summary" align="end" className="w-[min(640px,calc(100vw-32px))]">
      <p className="mb-3 text-sm font-medium">
        {filtered ? "Current search and filters" : "All listed loads"} · {loads.length.toLocaleString()} {loads.length === 1 ? "load" : "loads"}
      </p>
      <BillingKpiStrip loads={loads} compact />
    </PopoverContent>
  </Popover>;
}
