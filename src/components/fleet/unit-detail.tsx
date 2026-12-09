"use client";

/**
 * /fleet/[kind]/[id] (FLT-9): one unit's page — header with the operating
 * status and retirement badges, the at-a-glance strip (drivers, open
 * defects, documents, last DVIR), and the tabs. Documents is the compliance
 * spine's own DocumentSlotsTable for the unit subject (one engine, one
 * alert surface — REF §8 BORROW 1); Inspections is the unit's DVIR history.
 * Every action is DRAWN by the permissions mirror and enforced by its route
 * (C-2); a refusal arrives with its deciding fact (C-18) through
 * fleetRefusalMessage.
 */
import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { useConfirm } from "@/components/kit/confirm";
import { ArrowLeft, PencilSimple } from "@/components/kit/icons";
import { PageHeader } from "@/components/kit/page-header";
import { BlockSkeleton, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { toast } from "@/components/kit/toast";
import { DocumentSlotsTable } from "@/components/compliance/document-slots-table";
import { formatDateUTC } from "@/lib/date-utils";
import { enumCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useMe } from "@/lib/hooks/use-me";
import { useFleetUnit, useSetFleetUnitArchived, useUnitInspections } from "@/lib/hooks/use-fleet-units";
import { canManageFleet, canRetireFleet } from "@/lib/fleet/permissions";
import { fleetRefusalMessage } from "@/lib/fleet/refusal-message";
import type { FleetUnitKind } from "@/lib/fleet/validation";
import { defectsBadge, docsAttentionBadge, unitDescription, unitKindLabel, unitStatusBadge } from "@/lib/fleet/view";
import { UnitFuelTab } from "@/components/fuel/unit-fuel-tab";
import { UnitMaintenanceTab } from "@/components/maintenance/unit-maintenance-tab";
import { UnitEditDialog } from "./unit-edit-dialog";
import { UnitGeneralTab } from "./unit-general-tab";
import { UnitInspectionsTable } from "./unit-inspections-table";
import { UnitPerformanceTab } from "./unit-performance-tab";

const TABS = ["general", "documents", "inspections", "maintenance", "fuel", "performance"] as const;
type Tab = (typeof TABS)[number];
const WINDOWS = ["30", "90", "365"] as const;
type WindowDays = (typeof WINDOWS)[number];

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Card className="gap-1 p-4">
      <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="text-sm">{children}</div>
    </Card>
  );
}

function InspectionsTab({ kind, id }: { kind: FleetUnitKind; id: string }) {
  const [days, setDays] = useState<WindowDays>("90");
  const query = useUnitInspections(kind, id, Number(days));
  return (
    <div className="space-y-4">
      <div className="inline-flex items-center rounded-md border bg-muted/40 p-0.5">
        {WINDOWS.map((d) => (
          <Button key={d} variant="ghost" size="sm" aria-pressed={days === d} className={days === d ? "bg-background shadow-xs hover:bg-background" : ""} onClick={() => setDays(d)}>
            {d} days
          </Button>
        ))}
      </div>
      {query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={8} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Card className="p-0 overflow-hidden"><UnitInspectionsTable rows={query.data?.items ?? []} persistKey={`fleet-unit-inspections-${kind}`} /></Card>
          {query.data?.truncated ? <p className="text-xs text-muted-foreground">Showing the newest 200 — narrow the window to see the rest.</p> : null}
        </>
      )}
    </div>
  );
}

export function UnitDetail({ kind, id }: { kind: FleetUnitKind; id: string }) {
  const { data: me } = useMe();
  const confirm = useConfirm();
  const [tab, setTab] = useState<Tab>("general");
  const [editing, setEditing] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  useUrlState("tab", tab === "general" ? null : tab, setTab, enumCodec(TABS));
  const query = useFleetUnit(kind, id);
  const archive = useSetFleetUnitArchived(kind, id, {
    onSuccess: (_d, archived) => { setArchiveError(null); toast.success(archived ? "Unit retired" : "Unit restored"); },
    onError: (e) => setArchiveError(fleetRefusalMessage(e)),
  });

  if (query.isLoading) return <BlockSkeleton className="h-64" />;
  if (query.error || !query.data) {
    return <QueryError message={query.error ? fleetRefusalMessage(query.error) : "Not found"} onRetry={() => void query.refetch()} />;
  }
  const detail = query.data;
  const { unit, derived, inspections, docs } = detail;
  const archived = Boolean(unit.archivedAt);
  const status = unitStatusBadge(unit.status);
  const canManage = canManageFleet(me?.role) && !archived;
  const canRetire = canRetireFleet(me?.role);
  const docsBadge = docsAttentionBadge(docs);
  const defects = defectsBadge(derived.openDefects);

  const retire = async () => {
    const ok = await confirm({
      title: `Retire ${unitKindLabel(kind).toLowerCase()} ${unit.unitNumber}?`,
      body: "The unit leaves the dispatch selector and every active list. Its documents and inspections stay on record, and it can be restored later.",
      confirmLabel: "Retire unit",
    });
    if (ok) archive.mutate(true);
  };

  return (
    <div className="space-y-6">
      <Link href="/fleet" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft /> Fleet
      </Link>
      <PageHeader
        title={`${unitKindLabel(kind)} ${unit.unitNumber}`}
        description={unitDescription(unit)}
        actions={
          <div className="flex items-center gap-2">
            {!archived ? <Badge variant={status.variant}>{status.label}</Badge> : null}
            {archived ? <Badge variant="neutral">Retired {formatDateUTC(unit.archivedAt!)}</Badge> : null}
            {canManage ? <Button variant="outline" size="sm" onClick={() => setEditing(true)}><PencilSimple /> Edit</Button> : null}
            {canRetire && !archived ? <Button variant="outline" size="sm" onClick={retire} disabled={archive.isPending}>Retire</Button> : null}
            {canRetire && archived ? <Button size="sm" onClick={() => archive.mutate(false)} disabled={archive.isPending}>Restore</Button> : null}
          </div>
        }
      />
      {archiveError ? <p role="alert" className="text-sm text-danger">{archiveError}</p> : null}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Fact label="Assigned drivers">{derived.drivers.length ? derived.drivers.map((d) => d.name).join(", ") : <span className="text-muted-foreground">Unassigned</span>}</Fact>
        <Fact label="Open defects"><Badge variant={defects.variant}>{defects.label}</Badge></Fact>
        <Fact label="Documents"><Badge variant={docsBadge.variant}>{docsBadge.label}</Badge></Fact>
        <Fact label="Last DVIR">
          {inspections.last ? (
            <span>
              {formatDateUTC(inspections.last.shiftDate)} · {inspections.last.driverName}
              {inspections.last.safeToOperate ? null : <Badge variant="error" className="ml-2">Not safe</Badge>}
              {inspections.latestOdometer ? <span className="block text-xs text-muted-foreground">Odometer {inspections.latestOdometer.miles.toLocaleString()} mi ({formatDateUTC(inspections.latestOdometer.shiftDate)})</span> : null}
            </span>
          ) : (
            <span className="text-muted-foreground">None on record</span>
          )}
        </Fact>
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList variant="pill">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="inspections">Inspections{inspections.last30Days ? ` (${inspections.last30Days} in 30d)` : ""}</TabsTrigger>
          <TabsTrigger value="maintenance">Maintenance</TabsTrigger>
          {kind === "truck" ? <TabsTrigger value="fuel">Fuel</TabsTrigger> : null}
          <TabsTrigger value="performance">Performance</TabsTrigger>
        </TabsList>
        <TabsContent value="general" className="pt-4"><Card className="p-6"><UnitGeneralTab detail={detail} /></Card></TabsContent>
        <TabsContent value="documents" className="pt-4">
          <DocumentSlotsTable subject={kind === "truck" ? { type: "Truck", id } : { type: "Trailer", id }} />
        </TabsContent>
        <TabsContent value="inspections" className="pt-4"><InspectionsTab kind={kind} id={id} /></TabsContent>
        <TabsContent value="maintenance" className="pt-4"><UnitMaintenanceTab kind={kind} id={id} /></TabsContent>
        {kind === "truck" ? <TabsContent value="fuel" className="pt-4"><UnitFuelTab truckId={id} /></TabsContent> : null}
        <TabsContent value="performance" className="pt-4"><UnitPerformanceTab kind={kind} id={id} /></TabsContent>
      </Tabs>
      {editing ? <UnitEditDialog detail={detail} open onClose={() => setEditing(false)} /> : null}
    </div>
  );
}
