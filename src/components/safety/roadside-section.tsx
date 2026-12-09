"use client";

import { validDateRange } from "@/lib/date-utils";
import { DateRangeError } from "@/components/kit/date-range-error";

/**
 * /safety/roadside (SAF-5): the register page body — filter bar, the list,
 * the drawer. `?inspection=<id>` is URL state (push mode, the audit-activity
 * deep link opens the drawer). The write affordance is DRAWN only for
 * manage roles (permissions.ts mirror); every route re-checks (C-2).
 */
import { useState } from "react";
import { PageHeader } from "@/components/kit/page-header";
import { RoadsideKpiStrip } from "@/components/kpi/register-kpi-strips";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { DatePicker } from "@/components/kit/date-picker";
import { Plus } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { enumCodec, nullableStringCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";
import { useRoadsideInspections } from "@/lib/hooks/use-roadside";
import { canManageRoadside } from "@/lib/roadside/permissions";
import { ROADSIDE_STATUSES, ROADSIDE_STATUS_LABELS, type RoadsideStatus } from "@/lib/roadside/vocabulary";
import { RoadsideInspectionDrawer } from "./roadside-inspection-drawer";
import { RoadsideTable } from "./roadside-table";

type StatusFilter = RoadsideStatus | "all";

export function RoadsideSection() {
  const { data: me } = useMe();
  const { data: drivers = [] } = useDrivers();
  const [status, setStatus] = useState<StatusFilter>("all");
  const [driverId, setDriverId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  useUrlState("status", status === "all" ? null : status, setStatus, enumCodec(ROADSIDE_STATUSES));
  useUrlState<string | null>("inspection", openId, setOpenId, nullableStringCodec, { mode: "push", defaultValue: null });

  const query = useRoadsideInspections({
    ...(status === "all" ? {} : { status }),
    ...(driverId ? { driverId } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    includeArchived,
  });
  const canManage = canManageRoadside(me?.role);
  const drawerOpen = creating || openId !== null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Roadside inspections"
        description="The FMCSA roadside inspection register: each report, its violations, the fines they carry and the correction certification."
        actions={
          canManage ? (
            <Button onClick={() => { setOpenId(null); setCreating(true); }}>
              <Plus weight="bold" /> New inspection
            </Button>
          ) : null
        }
      />
      <RoadsideKpiStrip />
      <div className="flex flex-wrap items-end gap-3">
        <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
          <SelectTrigger className="w-[200px]" aria-label="Status filter"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {ROADSIDE_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>{ROADSIDE_STATUS_LABELS[s]}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={driverId} onValueChange={setDriverId}>
          <SelectTrigger className="w-[220px]" aria-label="Driver filter"><SelectValue placeholder="All drivers" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="">All drivers</SelectItem>
            {drivers.map((d) => (
              <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DatePicker value={from || undefined} onChange={(v) => setFrom(v ?? "")} ariaLabel="From date" placeholder="From" />
        <DatePicker value={to || undefined} onChange={(v) => setTo(v ?? "")} ariaLabel="To date" placeholder="To" />
        <Checkbox id="roadside-include-archived" checked={includeArchived} onCheckedChange={(c) => setIncludeArchived(c === true)} className="text-sm text-muted-foreground">
          Show archived
        </Checkbox>
      </div>
      {!validDateRange(from, to) ? <DateRangeError onClear={() => { setFrom(""); setTo(""); }} /> : query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={6} cols={9} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="p-0 overflow-hidden">
            <RoadsideTable rows={query.data?.items ?? []} onOpen={(id) => { setCreating(false); setOpenId(id); }} />
          </Card>
          {query.data?.nextCursor ? (
            <p className="text-xs text-muted-foreground">Showing the newest 100 — narrow the filters to see older inspections.</p>
          ) : null}
        </>
      )}
      {drawerOpen && (
        <RoadsideInspectionDrawer
          inspectionId={creating ? null : openId}
          open={drawerOpen}
          onClose={() => { setCreating(false); setOpenId(null); }}
          onCreated={(id) => { setCreating(false); setOpenId(id); }}
        />
      )}
    </div>
  );
}
