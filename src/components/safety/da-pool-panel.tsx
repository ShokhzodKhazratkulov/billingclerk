"use client";

/**
 * Random-pool memberships (SAF-7): the list, enrol, and remove-from-pool.
 * Admin only (mirror); every route re-checks.
 */
import * as React from "react";
import { Modal, Select as AntdSelect } from "antd";
import { Badge } from "@/components/kit/badge";
import { Button, KitButton } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { Checkbox } from "@/components/kit/checkbox";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { DatePicker } from "@/components/kit/date-picker";
import { EmptyState } from "@/components/empty-state";
import { Input } from "@/components/kit/input";
import { Plus, Users } from "@/components/kit/icons";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import { formatDateUTC, localCalendarDay } from "@/lib/date-utils";
import { daEnrollSchema } from "@/lib/drug-alcohol/validation";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useDaPool, useEnrollDaDriver, useUpdateDaMembership, type DaMembershipRow } from "@/lib/hooks/use-drug-alcohol";
import { daRefusalMessage } from "./da-test-dialog";

const LABEL = "text-2xs font-medium text-muted-foreground uppercase tracking-wide";

function EnrollDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data: drivers = [] } = useDrivers();
  const [driverId, setDriverId] = React.useState("");
  const [consortiumName, setConsortium] = React.useState("");
  const [enrolledOn, setEnrolledOn] = React.useState(localCalendarDay());
  const [error, setError] = React.useState<string | null>(null);
  const enroll = useEnrollDaDriver({ onSuccess: () => { toast.success("Driver enrolled"); onClose(); }, onError: (e) => setError(daRefusalMessage(e)) });
  const submit = () => {
    setError(null);
    const parsed = daEnrollSchema.safeParse({ driverId, consortiumName, enrolledOn });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields."); return; }
    enroll.mutate(parsed.data);
  };
  return (
    <Modal title="Enrol a driver in the random pool" open={open} onCancel={onClose} width={520} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[<KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>, <KitButton key="s" onClick={submit} isLoading={enroll.isPending}>Enrol</KitButton>]}>
      <div className="space-y-3">
        <div className="flex flex-col gap-1"><span className={LABEL}>Driver</span><AntdSelect value={driverId || undefined} onChange={(v) => setDriverId(v)} showSearch optionFilterProp="label" className="h-9" options={drivers.map((d) => ({ value: d.id, label: d.name }))} placeholder="Driver" /></div>
        <div className="flex flex-col gap-1"><label htmlFor="da-consortium" className={LABEL}>Consortium / TPA</label><Input id="da-consortium" value={consortiumName} onChange={(e) => setConsortium(e.target.value)} placeholder="e.g. DISA, or In-house" /></div>
        <div className="flex flex-col gap-1"><span className={LABEL}>Enrolled on</span><DatePicker value={enrolledOn} onChange={(v) => setEnrolledOn(v ?? "")} ariaLabel="Enrolled on" /></div>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </Modal>
  );
}

function RemoveDialog({ row, onClose }: { row: DaMembershipRow; onClose: () => void }) {
  const [removedOn, setRemovedOn] = React.useState(localCalendarDay());
  const [reason, setReason] = React.useState("");
  const update = useUpdateDaMembership({ onSuccess: () => { toast.success("Removed from pool"); onClose(); }, onError: (e) => toast.error(daRefusalMessage(e)) });
  return (
    <Modal title={`Remove ${row.driver.name} from the pool`} open onCancel={onClose} width={480} destroyOnHidden keyboard={false}
      wrapProps={{ onKeyDown: (e: React.KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); onClose(); } }}
      footer={[<KitButton key="c" variant="outline" onClick={onClose}>Cancel</KitButton>, <KitButton key="s" variant="destructive" isLoading={update.isPending} onClick={() => update.mutate({ id: row.id, patch: { removedOn, removalReason: reason } })}>Remove</KitButton>]}>
      <div className="space-y-3">
        <div className="flex flex-col gap-1"><span className={LABEL}>Removed on</span><DatePicker value={removedOn} onChange={(v) => setRemovedOn(v ?? "")} ariaLabel="Removed on" /></div>
        <div className="flex flex-col gap-1"><label htmlFor="da-removal" className={LABEL}>Reason</label><Input id="da-removal" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Left the company" /></div>
      </div>
    </Modal>
  );
}

const columns = (onRemove: (r: DaMembershipRow) => void): ColumnDef<DaMembershipRow>[] => [
  { id: "driver", header: "Driver", accessorFn: (r) => r.driver.name, meta: { mobilePriority: 1, width: 180, export: (r) => r.driver.name }, cell: ({ row }) => <span className="font-medium text-foreground">{row.original.driver.name}</span> },
  { accessorKey: "consortiumName", header: "Consortium / TPA", meta: { mobilePriority: 2, width: 200, export: (r) => r.consortiumName } },
  { id: "enrolledOn", header: "Enrolled", accessorFn: (r) => r.enrolledOn, meta: { width: 120, export: (r) => r.enrolledOn.slice(0, 10) }, cell: ({ row }) => <span className="tabular-nums">{formatDateUTC(row.original.enrolledOn)}</span> },
  { id: "status", header: "Status", accessorFn: (r) => (r.removedOn ? 1 : 0), meta: { width: 200, export: (r) => (r.removedOn ? `Removed ${r.removedOn.slice(0, 10)}` : "Open") }, cell: ({ row }) => (row.original.removedOn ? <span className="flex items-center gap-1.5"><Badge variant="neutral">Removed {formatDateUTC(row.original.removedOn)}</Badge><span className="text-xs text-muted-foreground">{row.original.removalReason}</span></span> : <Badge variant="success">In pool</Badge>) },
  { id: "actions", header: "", accessorFn: () => "", meta: { width: 110, export: () => "" }, cell: ({ row }) => (row.original.removedOn ? null : <Button variant="ghost" size="sm" onClick={(e) => { e.stopPropagation(); onRemove(row.original); }}>Remove</Button>) },
];

export function DaPoolPanel({ canManage }: { canManage: boolean }) {
  const [includeRemoved, setIncludeRemoved] = React.useState(false);
  const [enrolling, setEnrolling] = React.useState(false);
  const [removing, setRemoving] = React.useState<DaMembershipRow | null>(null);
  const query = useDaPool(includeRemoved);
  const cols = React.useMemo(() => columns(setRemoving), []);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Checkbox id="da-include-removed" checked={includeRemoved} onCheckedChange={(c) => setIncludeRemoved(c === true)} className="text-sm text-muted-foreground">Show removed</Checkbox>
        {canManage ? <Button onClick={() => setEnrolling(true)}><Plus weight="bold" /> Enrol driver</Button> : null}
      </div>
      {query.isLoading ? <Card className="p-0 overflow-hidden"><TableSkeleton rows={3} cols={5} /></Card> : query.error ? <QueryError message={query.error.message} onRetry={() => void query.refetch()} /> : (
        <Card className="p-0 overflow-hidden">
          <DataTable columns={cols} data={query.data?.items ?? []} getRowId={(r) => r.id} persistKey="safety-da-pool" initialSort={[{ id: "driver", desc: false }]}
            emptyState={<EmptyState icon={Users} title="Nobody in the pool" description="Enrol each safety-sensitive driver in the random selection pool." />} />
        </Card>
      )}
      {enrolling ? <EnrollDialog open onClose={() => setEnrolling(false)} /> : null}
      {removing ? <RemoveDialog row={removing} onClose={() => setRemoving(null)} /> : null}
    </div>
  );
}
