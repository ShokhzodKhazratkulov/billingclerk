"use client";

import { validDateRange } from "@/lib/date-utils";
import { DateRangeError } from "@/components/kit/date-range-error";

import * as React from "react";
import { Drawer } from "antd";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { DatePicker } from "@/components/kit/date-picker";
import { DownloadSimple, Plus } from "@/components/kit/icons";
import { PageHeader } from "@/components/kit/page-header";
import { AccidentsKpiStrip } from "@/components/kpi/register-kpi-strips";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  canExportAccidents,
  canWriteAccidents,
} from "@/lib/accidents/permissions";
import {
  enumCodec,
  nullableStringCodec,
  stringCodec,
  useUrlState,
  type UrlCodec,
} from "@/lib/hooks/use-url-state";
import {
  accidentRegisterExportUrl,
  useAccidents,
} from "@/lib/hooks/use-accidents";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";
import { AccidentDetailDrawer } from "./accident-detail-drawer";
import { AccidentForm } from "./accident-form";
import { AccidentRegisterTable } from "./accident-register-table";

const RECORDABLE_FILTERS = ["all", "recordable", "not-recordable"] as const;
type RecordableFilter = (typeof RECORDABLE_FILTERS)[number];

const booleanCodec: UrlCodec<boolean> = {
  encode: (value) => (value ? "1" : null),
  decode: (value) => (value === "1" ? true : value === "0" ? false : null),
};

export function AccidentsSection() {
  const { data: me } = useMe();
  const { data: drivers = [] } = useDrivers();
  const [driverId, setDriverId] = React.useState("");
  const [loadId, setLoadId] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [recordable, setRecordable] = React.useState<RecordableFilter>("all");
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState<string | null>(null);

  useUrlState("driverId", driverId, setDriverId, stringCodec);
  useUrlState("loadId", loadId, setLoadId, stringCodec);
  useUrlState("from", from, setFrom, stringCodec);
  useUrlState("to", to, setTo, stringCodec);
  useUrlState("recordable", recordable, setRecordable, enumCodec(RECORDABLE_FILTERS));
  useUrlState("archived", includeArchived, setIncludeArchived, booleanCodec);
  useUrlState<string | null>("accident", openId, setOpenId, nullableStringCodec, { mode: "push", defaultValue: null });
  useUrlState<string | null>("new", creating, setCreating, nullableStringCodec, { mode: "push", defaultValue: null });

  const query = useAccidents({
    ...(driverId ? { driverId } : {}),
    ...(loadId ? { loadId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(recordable === "all" ? {} : { recordable: recordable === "recordable" }),
    includeArchived,
  });
  const canWrite = canWriteAccidents(me?.role);
  const canExport = canExportAccidents(me?.role);
  const creatingOpen = creating === "1";

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accident register"
        description="The retained §390.15 register, post-accident testing facts, police reports and linked cargo claims."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canExport ? (
              <Button href={validDateRange(from, to) ? accidentRegisterExportUrl({ from, to }) : undefined} disabled={!validDateRange(from, to)} variant="outline" download>
                <DownloadSimple weight="bold" /> Export register (CSV)
              </Button>
            ) : null}
            {canWrite ? (
              <Button onClick={() => { setOpenId(null); setCreating("1"); }}>
                <Plus weight="bold" /> Record accident
              </Button>
            ) : null}
          </div>
        }
      />
      <AccidentsKpiStrip />

      <div className="flex flex-wrap items-end gap-3">
        <Select value={driverId || "__all__"} onValueChange={(value) => setDriverId(value === "__all__" ? "" : value)}>
          <SelectTrigger className="w-[220px]" aria-label="Driver filter"><SelectValue placeholder="All drivers" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">All drivers</SelectItem>
            {drivers.map((driver) => <SelectItem key={driver.id} value={driver.id}>{driver.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <DatePicker value={from || undefined} onChange={(value) => setFrom(value ?? "")} ariaLabel="Accidents from date" placeholder="From" />
        <DatePicker value={to || undefined} onChange={(value) => setTo(value ?? "")} ariaLabel="Accidents to date" placeholder="To" />
        <Select value={recordable} onValueChange={(value) => setRecordable(value as RecordableFilter)}>
          <SelectTrigger className="w-[190px]" aria-label="DOT recordable filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All accident facts</SelectItem>
            <SelectItem value="recordable">DOT recordable</SelectItem>
            <SelectItem value="not-recordable">Not recordable</SelectItem>
          </SelectContent>
        </Select>
        <Checkbox id="accident-include-archived" checked={includeArchived} onCheckedChange={(value) => setIncludeArchived(value === true)} className="text-sm text-muted-foreground">Include archived</Checkbox>
      </div>

      {loadId ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
          <span>Filtered to the load opened from Dispatch.</span>
          <Button variant="ghost" size="sm" onClick={() => setLoadId("")}>Clear load filter</Button>
        </div>
      ) : null}

      {!validDateRange(from, to) ? <DateRangeError onClear={() => { setFrom(""); setTo(""); }} /> : query.isLoading ? (
        <Card className="overflow-hidden p-0"><TableSkeleton rows={6} cols={10} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="overflow-hidden p-0">
            <AccidentRegisterTable rows={query.data?.items ?? []} onOpen={(id) => { setCreating(null); setOpenId(id); }} />
          </Card>
          {query.data?.nextCursor ? <p className="text-xs text-muted-foreground">Showing the newest 100 entries. Narrow the date window to view older accidents.</p> : null}
        </>
      )}

      {creatingOpen && canWrite ? (
        <Drawer open placement="right" width={620} title="Record accident" onClose={() => setCreating(null)}>
          <AccidentForm
            role={me?.role}
            initialLoadId={loadId || null}
            onCreated={(id) => { setCreating(null); setOpenId(id); }}
          />
        </Drawer>
      ) : null}
      {openId ? <AccidentDetailDrawer accidentId={openId} open onClose={() => setOpenId(null)} /> : null}
    </div>
  );
}
