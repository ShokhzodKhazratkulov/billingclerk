"use client";

/**
 * The IFTA tab of /fleet (Wave D): a quarter's WORKSHEET — entered jurisdiction
 * miles, purchased gallons from the fuel ledger, fleet MPG, taxable and net
 * gallons — plus the entries behind it. It is labelled a worksheet on purpose:
 * no tax rates, no dollars, nothing filed. Write affordances are DRAWN for the
 * IFTA write roles; PUT/DELETE re-check (C-2).
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Plus } from "@/components/kit/icons";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { StatCard } from "@/components/stat-card";
import { formatGallons, formatMpg } from "@/lib/fuel/derive";
import { recentQuarters } from "@/lib/ifta/derive";
import { canWriteIfta } from "@/lib/ifta/permissions";
import { QUARTER_PICKER_COUNT, isQuarterKey, type QuarterKey } from "@/lib/ifta/vocabulary";
import { useMe } from "@/lib/hooks/use-me";
import { useIftaEntries, useIftaWorksheet, type IftaEntryRow } from "@/lib/hooks/use-ifta";
import { IftaEntryDialog } from "./ifta-entry-dialog";
import { IftaEntriesTable, IftaWorksheetTable } from "./ifta-worksheet-table";

const HINTS = {
  mpg: { what: "Total entered miles ÷ motor-fuel gallons bought in the quarter (Diesel and Gasoline; DEF excluded), rounded to two decimal places.", why: "Every jurisdiction's taxable gallons use the displayed two-decimal fleet MPG. Taxable gallons are rounded to three decimals." },
  net: { what: "Taxable gallons − purchased gallons, per member jurisdiction.", why: "Positive means gallons you owe tax on there; negative is a credit. Rates are applied on the return, not here — this is a worksheet, not a filing." },
} as const;

export function IftaSection() {
  const { data: me } = useMe();
  const quarters = useMemo(() => recentQuarters(QUARTER_PICKER_COUNT), []);
  const [quarter, setQuarter] = useState<QuarterKey>(quarters[0]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<IftaEntryRow | null>(null);
  const worksheet = useIftaWorksheet(quarter);
  const entries = useIftaEntries(quarter);
  const canWrite = canWriteIfta(me?.role);
  const w = worksheet.data;
  const unitNumber = (id: string) => w?.trucks.find((t) => t.id === id)?.unitNumber ?? id;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Select value={quarter} onValueChange={(v) => { if (isQuarterKey(v)) setQuarter(v); }}>
            <SelectTrigger className="w-[160px]" aria-label="Quarter"><SelectValue /></SelectTrigger>
            <SelectContent>{quarters.map((q) => <SelectItem key={q} value={q}>{q}</SelectItem>)}</SelectContent>
          </Select>
          {w ? <span className="text-xs text-muted-foreground">{w.range.from} → {w.range.to}</span> : null}
        </div>
        {canWrite ? <Button onClick={() => setAdding(true)}><Plus weight="bold" /> Enter miles</Button> : null}
      </div>
      {worksheet.isLoading ? <KPISkeletonRow count={5} className="2xl:grid-cols-5" /> : worksheet.error ? <QueryError message={worksheet.error.message} onRetry={() => void worksheet.refetch()} /> : w ? (
        <div className="grid grid-cols-2 gap-6 md:grid-cols-3 2xl:grid-cols-5">
          <StatCard label="Miles entered" value={w.totalMiles.toLocaleString()} />
          <StatCard label="Motor fuel bought" value={`${formatGallons(w.totalGallonsThousandths)} gal`} />
          <StatCard label="Fleet MPG" value={formatMpg(w.fleetMpgHundredths)} info={HINTS.mpg} accent={w.fleetMpgHundredths === null && (w.totalMiles > 0 || w.totalGallonsThousandths > 0) ? "warning" : undefined} />
          <StatCard label="Trucks missing miles" value={String(w.trucksWithoutMiles.length)} accent={w.trucksWithoutMiles.length > 0 ? "danger" : undefined} hint={w.trucksWithoutMiles.length > 0 ? w.trucksWithoutMiles.map(unitNumber).join(", ") : undefined} />
          <StatCard label="Trucks without fuel" value={String(w.trucksWithoutFuel.length)} accent={w.trucksWithoutFuel.length > 0 ? "warning" : undefined} hint={w.trucksWithoutFuel.length > 0 ? w.trucksWithoutFuel.map(unitNumber).join(", ") : undefined} />
        </div>
      ) : null}
      {w && w.trucksWithoutMiles.length > 0 ? (
        <p className="text-xs text-warning-foreground">
          {w.trucksWithoutMiles.length === 1 ? "One truck" : `${w.trucksWithoutMiles.length} trucks`} bought fuel this quarter with no miles entered ({w.trucksWithoutMiles.map(unitNumber).join(", ")}) — the fleet MPG and every taxable figure are wrong until those miles are in.
        </p>
      ) : null}
      <section className="space-y-2">
        <div className="flex items-baseline justify-between"><h3 className="text-sm font-semibold">Worksheet by jurisdiction</h3><span className="text-xs text-muted-foreground">Worksheet, not a filing — no tax rates applied.</span></div>
        {worksheet.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={5} /></Card> : w ? <Card className="p-0 overflow-hidden"><IftaWorksheetTable rows={w.rows} quarter={quarter} /></Card> : null}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Entered miles</h3>
        {entries.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={4} /></Card> : entries.error ? <QueryError message={entries.error.message} onRetry={() => void entries.refetch()} /> : (
          <Card className="p-0 overflow-hidden"><IftaEntriesTable rows={entries.data?.items ?? []} quarter={quarter} onOpen={(row) => { if (canWrite) setEditing(row); }} /></Card>
        )}
      </section>
      {adding ? <IftaEntryDialog quarter={quarter} existing={null} open onClose={() => setAdding(false)} /> : null}
      {editing ? <IftaEntryDialog quarter={quarter} existing={editing} open onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
