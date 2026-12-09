"use client";

/**
 * /claims — the claims list + filters + the "New claim" dialog (spec §4.1).
 * ZERO server imports (C-8): vocabulary/view/validation leaves + hooks only.
 *
 * The dialog's load/VIN picker reads the load's active inspection through
 * useLoadInspection so a claim is filed against the exact per-VEHICLE
 * inspection (§0.4/D-2); the server copies vehicleId FROM that inspection
 * and refuses a mismatch. `requestId` is minted once per dialog open so a
 * double-submit replays instead of double-filing (C-7).
 */
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/kit/dialog";
import { Scales } from "@/components/kit/icons";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { PageHeader } from "@/components/kit/page-header";
import { ClaimsKpiStrip } from "@/components/kpi/register-kpi-strips";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { Textarea } from "@/components/kit/textarea";
import { toast } from "@/components/kit/toast";
import { EmptyState } from "@/components/empty-state";
import { formatDateUTC } from "@/lib/date-utils";
import { formatUSD } from "@/lib/money";
import { CLAIM_STATUSES, CLAIM_TYPES } from "@/lib/claims/claim-kinds";
import type { ClaimListRow } from "@/lib/claims/claim-dto";
import { canWriteClaims } from "@/lib/claims/claim-permissions";
import { NOT_ADJUDICATED_LABEL, adjudicationDisplay, claimStatusLabel, claimStatusTone, claimTypeLabel } from "@/lib/claims/claim-view";
import { useClaims, useCreateClaim } from "@/lib/hooks/use-claims";
import { useLoadInspection } from "@/lib/hooks/use-inspections";
import { useLoads } from "@/lib/hooks/use-loads";
import { useMe } from "@/lib/hooks/use-me";

const columns: ColumnDef<ClaimListRow, unknown>[] = [
  {
    accessorKey: "claimNumber",
    header: "Claim",
    meta: { mobilePriority: 1, export: (row) => row.claimNumber },
    cell: ({ row }) => (
      <Link href={`/claims/${encodeURIComponent(row.original.id)}`} className="font-medium text-foreground hover:text-primary hover:underline">
        {row.original.claimNumber}
      </Link>
    ),
  },
  { accessorKey: "claimType", header: "Type", meta: { export: (row) => claimTypeLabel(row.claimType) }, cell: ({ row }) => claimTypeLabel(row.original.claimType) },
  {
    accessorKey: "status",
    header: "Status",
    meta: { mobilePriority: 2, export: (row) => claimStatusLabel(row.status) },
    cell: ({ row }) => <Badge variant={claimStatusTone(row.original.status)}>{claimStatusLabel(row.original.status)}</Badge>,
  },
  { id: "load", header: "Load", accessorFn: (row) => row.load?.loadNumber ?? "", meta: { export: (row) => row.load?.loadNumber ?? "" }, cell: ({ row }) => row.original.load?.loadNumber ?? "—" },
  { id: "vin", header: "VIN", accessorFn: (row) => row.vehicle?.rawVin ?? "", meta: { export: (row) => row.vehicle?.rawVin ?? "" }, cell: ({ row }) => <span className="font-mono text-xs">{row.original.vehicle?.rawVin ?? "—"}</span> },
  { accessorKey: "claimedAmountCents", header: "Claimed", meta: { export: (row) => row.claimedAmountCents }, cell: ({ row }) => <span className="tabular-nums">{formatUSD(row.original.claimedAmountCents)}</span> },
  {
    id: "adjudicated",
    header: "Adjudicated",
    accessorFn: (row) => row.approvedAmountCents ?? -1,
    meta: { export: (row) => (row.approvedAmountCents === null ? NOT_ADJUDICATED_LABEL : row.approvedAmountCents) },
    cell: ({ row }) => {
      const a = adjudicationDisplay(row.original.approvedAmountCents);
      return a.kind === "amount" ? <span className="tabular-nums">{a.label}</span> : <span className="text-muted-foreground">{NOT_ADJUDICATED_LABEL}</span>;
    },
  },
  { accessorKey: "reportedDate", header: "Reported", meta: { export: (row) => formatDateUTC(row.reportedDate) }, cell: ({ row }) => formatDateUTC(row.original.reportedDate) },
  { accessorKey: "createdAt", header: "Created", meta: { mobileHidden: true, export: (row) => formatDateUTC(row.createdAt) }, cell: ({ row }) => formatDateUTC(row.original.createdAt) },
];

export function ClaimsTable() {
  const search = useSearchParams();
  const { data: me } = useMe();
  const [status, setStatus] = React.useState<string>("all");
  const [claimType, setClaimType] = React.useState<string>("all");
  const [q, setQ] = React.useState("");
  const loadId = search?.get("loadId") ?? null;
  const [newOpen, setNewOpen] = React.useState(search?.get("new") === "1");
  const filters = { status: status === "all" ? null : status, claimType: claimType === "all" ? null : claimType, q: q.trim() || null, loadId };
  const query = useClaims(filters);
  const rows = query.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Claims"
        description="Per-VIN cargo and physical damage claims, filed on signed inspection evidence."
        actions={canWriteClaims(me?.role) ? <Button onClick={() => setNewOpen(true)}>New claim</Button> : undefined}
      />
      <ClaimsKpiStrip />
      <div className="flex flex-wrap items-center gap-3">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[160px]" aria-label="Status filter"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            {CLAIM_STATUSES.map((s) => <SelectItem key={s} value={s}>{claimStatusLabel(s)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={claimType} onValueChange={setClaimType}>
          <SelectTrigger className="w-[180px]" aria-label="Type filter"><SelectValue placeholder="Type" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            {CLAIM_TYPES.map((t) => <SelectItem key={t} value={t}>{claimTypeLabel(t)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input aria-label="Search claims" placeholder="Claim # or VIN" value={q} onChange={(e) => setQ(e.target.value)} className="w-[220px]" />
        {loadId ? <Badge variant="info">Filtered to one load</Badge> : null}
      </div>
      {query.isLoading ? (
        <Card className="p-0 overflow-hidden"><TableSkeleton rows={6} cols={8} /></Card>
      ) : query.error ? (
        <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <Card className="p-0 overflow-hidden">
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(row) => row.id}
            persistKey="claims"
            initialSort={[{ id: "createdAt", desc: true }]}
            showExport={false}
            emptyState={<EmptyState icon={Scales} title="No claims" description="File a claim from a signed inspection to start a packet." />}
          />
        </Card>
      )}
      <NewClaimDialog open={newOpen} onOpenChange={setNewOpen} initialLoadId={loadId} />
    </div>
  );
}

function NewClaimDialog({ open, onOpenChange, initialLoadId }: { open: boolean; onOpenChange: (o: boolean) => void; initialLoadId: string | null }) {
  const { data: loads = [] } = useLoads({ enabled: open });
  const [loadId, setLoadId] = React.useState<string>(initialLoadId ?? "");
  const [vehicleId, setVehicleId] = React.useState<string>("");
  const [claimType, setClaimType] = React.useState<string>("CargoDamage");
  const [claimed, setClaimed] = React.useState("");
  const [reportedDate, setReportedDate] = React.useState(new Date().toISOString().slice(0, 10));
  const [description, setDescription] = React.useState("");
  const [requestId, setRequestId] = React.useState(() => crypto.randomUUID());
  const load = loads.find((l) => l.id === loadId) ?? null;
  const vehicles = (load?.order?.vehicles ?? []).filter((v) => v.assignedLoadId === loadId);
  const { data: inspection } = useLoadInspection(loadId || null, { enabled: open && Boolean(loadId), vehicleId: vehicleId || null });
  const create = useCreateClaim();

  React.useEffect(() => {
    if (open) {
      setRequestId(crypto.randomUUID());
      if (initialLoadId) setLoadId(initialLoadId);
    }
  }, [open, initialLoadId]);
  React.useEffect(() => {
    if (!vehicles.some((v) => v.id === vehicleId)) setVehicleId(vehicles[0]?.id ?? "");
  }, [vehicles, vehicleId]);

  const submit = () => {
    create.mutate(
      {
        requestId,
        claimType,
        loadId: loadId || null,
        inspectionId: inspection?.id ?? null,
        vehicleId: inspection?.vehicleId ?? vehicleId ?? null,
        claimedAmountCents: claimed,
        reportedDate,
        description: description.trim() || null,
      },
      {
        onSuccess: (res) => {
          toast.success(`${res.claim.claimNumber} filed`);
          onOpenChange(false);
          setClaimed("");
          setDescription("");
        },
      }
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New claim</DialogTitle>
          <DialogDescription>Pick the load and VIN; the claim cites that vehicle&apos;s active inspection so its signed marks can be linked as evidence.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="claim-load">Load</Label>
            <Select value={loadId} onValueChange={setLoadId}>
              <SelectTrigger id="claim-load" aria-label="Load"><SelectValue placeholder="Select a load" /></SelectTrigger>
              <SelectContent>
                {loads.map((l) => <SelectItem key={l.id} value={l.id}>{l.loadNumber ?? l.id} · {l.customerName}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {vehicles.length > 0 ? (
            <div className="grid gap-1.5">
              <Label htmlFor="claim-vin">VIN</Label>
              <Select value={vehicleId} onValueChange={setVehicleId}>
                <SelectTrigger id="claim-vin" aria-label="VIN"><SelectValue placeholder="Select a vehicle" /></SelectTrigger>
                <SelectContent>
                  {vehicles.map((v) => <SelectItem key={v.id} value={v.id}>{v.rawVin ?? v.id} · {v.vehicleInfo ?? ""}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground" data-testid="claim-inspection-hint">
            {inspection ? `Inspection ${inspection.status} · pickup ${inspection.pickupSignedAt ? "signed" : "unsigned"} · delivery ${inspection.deliverySignedAt ? "signed" : "unsigned"}` : "No active inspection for this VIN — the claim will carry no evidence."}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor="claim-type">Type</Label>
            <Select value={claimType} onValueChange={setClaimType}>
              <SelectTrigger id="claim-type" aria-label="Claim type"><SelectValue /></SelectTrigger>
              <SelectContent>{CLAIM_TYPES.map((t) => <SelectItem key={t} value={t}>{claimTypeLabel(t)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="claim-claimed">Claimed amount (USD)</Label>
              <Input id="claim-claimed" inputMode="decimal" placeholder="1500.00" value={claimed} onChange={(e) => setClaimed(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="claim-reported">Reported date</Label>
              <Input id="claim-reported" type="date" value={reportedDate} onChange={(e) => setReportedDate(e.target.value)} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="claim-description">Description</Label>
            <Textarea id="claim-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} isLoading={create.isPending} disabled={!claimed.trim()}>File claim</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
