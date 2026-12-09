"use client";

/**
 * /safety/drug-alcohol (SAF-7): the program register — a KPI strip of the
 * server's counts, the per-driver status (a DISPLAY, said in words, C-52),
 * the test register and the random pool. Admin only (permissions mirror);
 * every route re-checks and audits each read.
 */
import { useState } from "react";
import { PageHeader } from "@/components/kit/page-header";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { Plus } from "@/components/kit/icons";
import { KPISkeletonRow, QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { StatCard } from "@/components/stat-card";
import { canManageDrugAlcohol } from "@/lib/drug-alcohol/permissions";
import { DA_RESULTS, DA_RESULT_LABELS, DA_TEST_TYPES, DA_TEST_TYPE_LABELS } from "@/lib/drug-alcohol/vocabulary";
import { enumCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";
import { useDaStatus, useDaTests, type DaTestRow } from "@/lib/hooks/use-drug-alcohol";
import { DaPoolPanel } from "./da-pool-panel";
import { DaStatusTable } from "./da-status-table";
import { DaTestDialog } from "./da-test-dialog";
import { DaTestsTable } from "./da-tests-table";

const TABS = ["drivers", "tests", "pool"] as const;
type Tab = (typeof TABS)[number];

export function DrugAlcoholSection() {
  const { data: me } = useMe();
  const { data: drivers = [] } = useDrivers();
  const [tab, setTab] = useState<Tab>("drivers");
  const [driverId, setDriverId] = useState("");
  const [testType, setTestType] = useState("");
  const [result, setResult] = useState("");
  const [includeVoided, setIncludeVoided] = useState(false);
  const [creating, setCreating] = useState<{ driverId?: string } | null>(null);
  const [editing, setEditing] = useState<DaTestRow | null>(null);
  useUrlState("tab", tab === "drivers" ? null : tab, setTab, enumCodec(TABS));
  const status = useDaStatus();
  const tests = useDaTests({ driverId, testType, result, includeVoided });
  const canManage = canManageDrugAlcohol(me?.role);
  const c = status.data?.counts;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Drug & alcohol program"
        description="Part 382 in one place: who is in the random pool, every test and its result, and each driver's standing. The standing is a display — it does not stop a dispatch. Where a consortium or TPA portal holds the official record, this is the carrier's own copy."
        actions={canManage ? <Button onClick={() => setCreating({})}><Plus weight="bold" /> Record test</Button> : null}
      />
      {status.isLoading ? <KPISkeletonRow count={5} className="2xl:grid-cols-5" /> : status.error ? <QueryError message={status.error.message} onRetry={() => void status.refetch()} /> : (
        <div className="grid grid-cols-2 gap-6 md:grid-cols-3 2xl:grid-cols-5">
          <StatCard label="Cleared (display)" value={String(c?.cleared ?? 0)} accent="success" />
          <StatCard label="Needs attention" value={String(c?.attention ?? 0)} accent={c && c.attention > 0 ? "warning" : undefined} />
          <StatCard label="Not cleared" value={String(c?.notCleared ?? 0)} accent={c && c.notCleared > 0 ? "danger" : undefined} />
          <StatCard label="In random pool" value={`${c?.enrolled ?? 0} of ${status.data?.drivers.length ?? 0}`} />
          <StatCard label="Results pending" value={String(c?.pending ?? 0)} />
        </div>
      )}
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList variant="pill">
          <TabsTrigger value="drivers">Drivers</TabsTrigger>
          <TabsTrigger value="tests">Tests</TabsTrigger>
          <TabsTrigger value="pool">Random pool</TabsTrigger>
        </TabsList>
        <TabsContent value="drivers" className="pt-4">
          {status.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={7} /></Card> : status.data ? (
            <Card className="p-0 overflow-hidden"><DaStatusTable rows={status.data.drivers} onOpen={(id) => { setDriverId(id); setTab("tests"); }} /></Card>
          ) : null}
        </TabsContent>
        <TabsContent value="tests" className="pt-4 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Select value={driverId} onValueChange={setDriverId}>
              <SelectTrigger className="w-[220px]" aria-label="Driver filter"><SelectValue placeholder="All drivers" /></SelectTrigger>
              <SelectContent><SelectItem value="">All drivers</SelectItem>{drivers.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={testType} onValueChange={setTestType}>
              <SelectTrigger className="w-[190px]" aria-label="Test type filter"><SelectValue placeholder="All types" /></SelectTrigger>
              <SelectContent><SelectItem value="">All types</SelectItem>{DA_TEST_TYPES.map((t) => <SelectItem key={t} value={t}>{DA_TEST_TYPE_LABELS[t]}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={result} onValueChange={setResult}>
              <SelectTrigger className="w-[170px]" aria-label="Result filter"><SelectValue placeholder="All results" /></SelectTrigger>
              <SelectContent><SelectItem value="">All results</SelectItem>{DA_RESULTS.map((r) => <SelectItem key={r} value={r}>{DA_RESULT_LABELS[r]}</SelectItem>)}</SelectContent>
            </Select>
            <Checkbox id="da-include-voided" checked={includeVoided} onCheckedChange={(v) => setIncludeVoided(v === true)} className="text-sm text-muted-foreground">Show voided</Checkbox>
          </div>
          {tests.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={4} cols={8} /></Card> : tests.error ? <QueryError message={tests.error.message} onRetry={() => void tests.refetch()} /> : (
            <>
              <Card className="p-0 overflow-hidden"><DaTestsTable rows={tests.data?.items ?? []} onOpen={(r) => setEditing(r)} /></Card>
              {tests.data?.nextCursor ? <p className="text-xs text-muted-foreground">Showing the newest 200 — narrow the filters to see older tests.</p> : null}
            </>
          )}
        </TabsContent>
        <TabsContent value="pool" className="pt-4"><DaPoolPanel canManage={canManage} /></TabsContent>
      </Tabs>
      {creating ? <DaTestDialog existing={null} defaultDriverId={creating.driverId} open onClose={() => setCreating(null)} /> : null}
      {editing ? <DaTestDialog existing={editing} open onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
