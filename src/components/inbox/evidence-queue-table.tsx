"use client";

import { useEffect, useMemo, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/kit/sheet";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { EmptyState } from "@/components/empty-state";
import { FileText } from "@/components/kit/icons";
import { formatUSD } from "@/lib/money";
import { EVIDENCE_QUEUE_STATUSES, useReconEvidence, type EvidenceQueueFilters, type EvidenceQueueRow, type EvidenceQueueStatus } from "@/lib/hooks/use-recon-agent";
import { EvidenceReviewCard, STATUS_LABEL, STATUS_VARIANT, evidenceMethodLabel } from "./evidence-review-card";
import { ReviewQueueTable, useReviewQueueFocus } from "./review-queue-table";

const MIN_SEARCH_LENGTH = 2;
const SEARCH_DEBOUNCE_MS = 300;

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function dedupeById(rows: EvidenceQueueRow[]): EvidenceQueueRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}

function evidenceReference(row: EvidenceQueueRow): string {
  return row.linkedLoadNumber ? `Load ${row.linkedLoadNumber}` : row.claimedRef ?? row.payerLabel ?? row.subject ?? "Reference not available";
}

export function EvidenceQueueTable() {
  const [status, setStatus] = useState<EvidenceQueueStatus | "all">("all");
  const [searchInput, setSearchInput] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const reviewFocus = useReviewQueueFocus("#evidence-workbench-search");
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const debouncedSearch = useDebounced(searchInput, SEARCH_DEBOUNCE_MS).trim();
  const effectiveSearch = debouncedSearch.length >= MIN_SEARCH_LENGTH ? debouncedSearch : undefined;
  const filters = useMemo<EvidenceQueueFilters>(() => ({
    status: status === "all" ? undefined : status,
    search: effectiveSearch,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
  }), [status, effectiveSearch, dateFrom, dateTo]);
  const { data, isLoading, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage, isFetching } = useReconEvidence(filters);
  const rows = useMemo(() => dedupeById(data?.pages.flatMap((page) => page.rows) ?? []), [data]);
  const total = data?.pages[0]?.total ?? 0;
  const truncated = data?.pages.some((page) => page.truncated) ?? false;
  const searchTooShort = debouncedSearch.length > 0 && debouncedSearch.length < MIN_SEARCH_LENGTH;
  const reviewCount = rows.filter((row) => !["matched", "consumed", "not_billing", "source_unavailable"].includes(row.status)).length;
  const suspectDateCount = rows.filter((row) => row.datePlausibility === "implausible").length;
  const activeFilters = status !== "all" || searchInput !== "" || dateFrom !== "" || dateTo !== "";
  // Resolve the current source from the query; only its ID is local state (C-4).
  const inspected = rows.find((row) => row.id === inspectedId);

  const columns: ColumnsType<EvidenceQueueRow> = [
    { key: "reference", title: "Reference", width: 220, render: (_, row) => <div className="break-words"><p className="text-sm font-medium">{evidenceReference(row)}</p>{row.payerLabel && <p className="text-xs text-muted-foreground">{row.payerLabel}</p>}</div> },
    { key: "source", title: "Source", width: 250, render: (_, row) => <div className="break-words"><p className="text-sm">{row.subject ?? row.sender ?? evidenceMethodLabel(row.method)}</p><p className="text-xs text-muted-foreground">{row.hasOriginal ? "Original available" : "Original unavailable"}</p></div> },
    { key: "amount", title: "Amount · basis", width: 175, align: "right", render: (_, row) => <div><p className="font-medium tabular-nums">{row.amountCents === null ? "No amount found" : formatUSD(row.amountCents)}</p><p className="text-xs text-muted-foreground">Payment evidence</p></div> },
    { key: "received", title: "Received", width: 118, render: (_, row) => <time dateTime={row.receivedAt} title={new Date(row.receivedAt).toLocaleString()} className="text-xs">{new Date(row.receivedAt).toLocaleDateString()}</time> },
    { key: "state", title: "State", width: 150, render: (_, row) => <div><Badge variant={STATUS_VARIANT[row.status]}>{STATUS_LABEL[row.status]}</Badge>{row.datePlausibility === "implausible" && <p className="mt-1 text-xs text-warning">Payment date needs review</p>}</div> },
    { key: "review", title: <span className="sr-only">Review</span>, width: 92, fixed: "right", render: (_, row) => <Button size="sm" variant="outline" data-review-id={row.id} onClick={() => { reviewFocus.remember(row.id); setInspectedId(row.id); }} aria-label={`Review ${evidenceReference(row)}`}>Review</Button> },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3">
        <p className="text-sm"><strong className="font-semibold tabular-nums">{data === undefined ? "—" : total}</strong> evidence records in this view <span className="text-xs text-muted-foreground">· {rows.length} loaded · {reviewCount} need review · {suspectDateCount} date warnings</span></p>
        <Button size="sm" variant="outline" onClick={() => void refetch()} disabled={isFetching}>Refresh</Button>
      </div>

      <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-[180px_minmax(240px,1fr)_152px_152px_auto]">
        <label htmlFor="evidence-workbench-status" className="grid gap-1 text-xs font-medium text-muted-foreground">State
          <Select value={status} onValueChange={(value) => setStatus(value as EvidenceQueueStatus | "all")}>
            <SelectTrigger id="evidence-workbench-status" size="sm" aria-label="Status filter"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Exceptions first</SelectItem>{EVIDENCE_QUEUE_STATUSES.map((value) => <SelectItem key={value} value={value}>{STATUS_LABEL[value]}</SelectItem>)}</SelectContent>
          </Select>
        </label>
        <label htmlFor="evidence-workbench-search" className="grid gap-1 text-xs font-medium text-muted-foreground">Search evidence
          <Input id="evidence-workbench-search" placeholder="Sender, payer, or reference" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} />
          {searchTooShort && <span>Type at least 2 characters.</span>}
        </label>
        <label htmlFor="evidence-workbench-from" className="grid gap-1 text-xs font-medium text-muted-foreground">From<Input id="evidence-workbench-from" type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} /></label>
        <label htmlFor="evidence-workbench-to" className="grid gap-1 text-xs font-medium text-muted-foreground">To<Input id="evidence-workbench-to" type="date" value={dateTo} onChange={(event) => setDateTo(event.target.value)} /></label>
        {activeFilters && <Button className="self-end" size="sm" variant="ghost" onClick={() => { setStatus("all"); setSearchInput(""); setDateFrom(""); setDateTo(""); }}>Clear filters</Button>}
      </div>

      {truncated && <p role="alert" className="rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">The result limit was reached. Narrow the filters to inspect all evidence; the count may be incomplete.</p>}
      {isLoading ? <TableSkeleton rows={8} cols={6} /> : error ? <QueryError message={error.message} onRetry={() => void refetch()} /> : rows.length === 0 ? <EmptyState icon={FileText} variant="card" title={activeFilters ? "No matching evidence" : "No evidence to review"} description={activeFilters ? "Change or clear filters to see other evidence." : "Payment sources and extraction exceptions will appear here when intake receives them."} /> : <ReviewQueueTable rows={rows} columns={columns} label="Evidence review queue" />}

      <div className="flex items-center justify-between text-xs text-muted-foreground"><span>Showing {rows.length} of {total}</span>{hasNextPage && <Button variant="outline" size="sm" onClick={() => void fetchNextPage()} isLoading={isFetchingNextPage}>Load more</Button>}</div>

      <Sheet open={inspectedId !== null} onOpenChange={(open) => { if (!open) { setInspectedId(null); reviewFocus.restore(); } }}>
        <SheetContent className="sm:w-[720px] sm:max-w-[92vw] p-0" afterOpenChange={(open) => { if (!open) reviewFocus.restore(); }}>
          <SheetHeader className="pr-12"><SheetTitle>Review evidence</SheetTitle><SheetDescription>{inspected ? evidenceReference(inspected) : "This evidence is no longer in the current view."}</SheetDescription></SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{inspected ? <EvidenceReviewCard key={inspected.id} row={inspected} /> : <p role="status" className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">The queue changed while this inspector was open. Close it to review the current evidence.</p>}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
