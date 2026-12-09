"use client";

/**
 * /fleet (FLT-9, Wave D): the equipment workspace body — KPI strip, the
 * Trucks/Trailers tabs, the list. Row click opens the unit page. The write
 * affordances (Add truck / Add trailer) are DRAWN only for manage roles
 * (permissions.ts mirror); POST /api/fleet re-checks (C-2), and the org-level
 * fleet-assets switch decides whether any write lands at all.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/kit/page-header";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Plus } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { FleetCreateDialog } from "@/components/fleet-create-dialog";
import { enumCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useMe } from "@/lib/hooks/use-me";
import { useFleetUnits, type FleetUnitRow } from "@/lib/hooks/use-fleet-units";
import { canManageFleet } from "@/lib/fleet/permissions";
import { FLEET_UNIT_KINDS, type FleetUnitKind } from "@/lib/fleet/validation";
import { unitHref } from "@/lib/fleet/view";
import { FuelSection } from "@/components/fuel/fuel-section";
import { WorkOrdersSection } from "@/components/maintenance/work-orders-section";
import { FleetKpiStrip } from "./fleet-kpi-strip";
import { FleetPerformanceSection } from "./fleet-performance-section";
import { FleetUnitsTable } from "./fleet-units-table";
import { IftaSection } from "./ifta-section";

const FLEET_TABS = [...FLEET_UNIT_KINDS, "work-orders", "fuel", "performance", "ifta"] as const;
type FleetTab = (typeof FLEET_TABS)[number];

export function FleetSection() {
  const router = useRouter();
  const { data: me } = useMe();
  const [tab, setTab] = useState<FleetTab>("truck");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [creating, setCreating] = useState<FleetUnitKind | null>(null);
  useUrlState("tab", tab === "truck" ? null : tab, setTab, enumCodec(FLEET_TABS));

  const query = useFleetUnits(includeArchived);
  const canManage = canManageFleet(me?.role);
  const open = (row: FleetUnitRow) => router.push(unitHref(row.kind, row.id));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fleet"
        description="Every truck and trailer: who is on it, what is due on it, what is broken on it."
        actions={
          canManage ? (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setCreating("trailer")}><Plus weight="bold" /> Add trailer</Button>
              <Button onClick={() => setCreating("truck")}><Plus weight="bold" /> Add truck</Button>
            </div>
          ) : null
        }
      />
      <FleetKpiStrip />
      <Tabs value={tab} onValueChange={(v) => setTab(v as FleetTab)}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList variant="pill">
            <TabsTrigger value="truck">Trucks{query.data ? ` (${query.data.trucks.length})` : ""}</TabsTrigger>
            <TabsTrigger value="trailer">Trailers{query.data ? ` (${query.data.trailers.length})` : ""}</TabsTrigger>
            <TabsTrigger value="work-orders">Work orders</TabsTrigger>
            <TabsTrigger value="fuel">Fuel</TabsTrigger>
            <TabsTrigger value="performance">Performance</TabsTrigger>
            <TabsTrigger value="ifta">IFTA</TabsTrigger>
          </TabsList>
          <Checkbox
            id="fleet-include-archived"
            checked={includeArchived}
            onCheckedChange={(c) => setIncludeArchived(c === true)}
            className="text-sm text-muted-foreground"
          >
            Show retired units
          </Checkbox>
        </div>
        {FLEET_UNIT_KINDS.map((kind) => (
          <TabsContent key={kind} value={kind} className="pt-4">
            {query.isLoading ? (
              <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={8} /></Card>
            ) : query.error ? (
              <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
            ) : (
              <Card className="p-0 overflow-hidden">
                <FleetUnitsTable kind={kind} rows={kind === "truck" ? query.data?.trucks ?? [] : query.data?.trailers ?? []} onOpen={open} />
              </Card>
            )}
          </TabsContent>
        ))}
        <TabsContent value="work-orders" className="pt-4"><WorkOrdersSection /></TabsContent>
        <TabsContent value="fuel" className="pt-4"><FuelSection /></TabsContent>
        <TabsContent value="performance" className="pt-4"><FleetPerformanceSection /></TabsContent>
        <TabsContent value="ifta" className="pt-4"><IftaSection /></TabsContent>
      </Tabs>
      {query.data?.docsTruncated ? (
        <p className="text-xs text-muted-foreground">The documents column counts the 1,000 most urgent items only — open Compliance for the full list.</p>
      ) : null}
      {creating ? (
        <FleetCreateDialog
          kind={creating}
          open
          onClose={() => setCreating(null)}
          onCreated={(created) => router.push(unitHref(created.kind, created.id))}
        />
      ) : null}
    </div>
  );
}
