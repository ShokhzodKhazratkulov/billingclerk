"use client";

import { validDateRange } from "@/lib/date-utils";
import { DateRangeError } from "@/components/kit/date-range-error";

/**
 * The Fuel tab of /fleet: filters, the ledger, Add and Import. Write
 * affordances are DRAWN for the fuel write roles (admin/dispatcher/
 * accountant); every route re-checks (C-2).
 */
import { useState } from "react";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { DatePicker } from "@/components/kit/date-picker";
import { Plus, UploadSimple } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { useFleet } from "@/lib/hooks/use-fleet";
import { useMe } from "@/lib/hooks/use-me";
import { useFuel, type FuelRow } from "@/lib/hooks/use-fuel";
import { FuelEntryDialog } from "./fuel-entry-dialog";
import { FuelImportDialog } from "./fuel-import-dialog";
import { FuelTable } from "./fuel-table";

export const canWriteFuel = (role: string | undefined) => role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant";

export function FuelSection() {
  const { data: me } = useMe();
  const { data: fleet } = useFleet();
  const [truckId, setTruckId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const [editing, setEditing] = useState<FuelRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const query = useFuel({ ...(truckId ? { truckId } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), includeVoided });
  const canWrite = canWriteFuel(me?.role);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Select value={truckId} onValueChange={setTruckId}>
            <SelectTrigger className="w-[180px]" aria-label="Truck filter"><SelectValue placeholder="All trucks" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="">All trucks</SelectItem>
              {(fleet?.trucks ?? []).map((t) => <SelectItem key={t.id} value={t.id}>{t.unitNumber}</SelectItem>)}
            </SelectContent>
          </Select>
          <DatePicker value={from || undefined} onChange={(v) => setFrom(v ?? "")} ariaLabel="From date" placeholder="From" />
          <DatePicker value={to || undefined} onChange={(v) => setTo(v ?? "")} ariaLabel="To date" placeholder="To" />
          <Checkbox id="fuel-include-voided" checked={includeVoided} onCheckedChange={(c) => setIncludeVoided(c === true)} className="text-sm text-muted-foreground">Show voided</Checkbox>
        </div>
        {canWrite ? (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setImporting(true)}><UploadSimple /> Import statement</Button>
            <Button onClick={() => setAdding(true)}><Plus weight="bold" /> Add purchase</Button>
          </div>
        ) : null}
      </div>
      {!validDateRange(from, to) ? <DateRangeError onClear={() => { setFrom(""); setTo(""); }} /> : query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={5} cols={9} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="p-0 overflow-hidden"><FuelTable rows={query.data?.items ?? []} onOpen={(row) => setEditing(row)} /></Card>
          {query.data?.nextCursor ? <p className="text-xs text-muted-foreground">Showing the newest 200 — narrow the filters to see older purchases.</p> : null}
        </>
      )}
      {adding ? <FuelEntryDialog existing={null} open onClose={() => setAdding(false)} /> : null}
      {editing ? <FuelEntryDialog existing={editing} open onClose={() => setEditing(null)} /> : null}
      {importing ? <FuelImportDialog open onClose={() => setImporting(false)} /> : null}
    </div>
  );
}
