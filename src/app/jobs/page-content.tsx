"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "@/components/kit/toast";
import { ArrowClockwise, ArrowSquareOut, Tray } from "@/components/kit/icons";
import { AppShell } from "@/components/kit/app-shell";
import { PageHeader } from "@/components/kit/page-header";
import { EmptyState } from "@/components/empty-state";
import { JobsRecordedActivity } from "@/components/jobs-recorded-activity";
import { Card } from "@/components/kit/card";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { DataTable, type ColumnDef } from "@/components/kit/data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/kit/tabs";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { useMe } from "@/lib/hooks/use-me";
import { useJobs, useRetryJob, type Job, type JobStatus } from "@/lib/hooks/use-jobs";
import { useUrlState, enumCodec } from "@/lib/hooks/use-url-state";

/** Job status → semantic Badge variant. */
const STATUS_VARIANT: Record<string, "success" | "error" | "warning" | "neutral"> = {
  Done: "success",
  Failed: "error",
  Processing: "warning",
  Pending: "neutral",
};

const FILTERS: { value: JobStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "Failed", label: "Failed" },
  { value: "Pending", label: "Pending" },
  { value: "Processing", label: "Processing" },
  { value: "Done", label: "Done" },
];

type JobsTab = "jobs" | "activity";

function canViewRecordedActivity(role: string | undefined): boolean {
  return role === "owner" || role === "admin" || role === "dispatcher" || role === "accountant";
}

function absoluteTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

/**
 * Jobs page (Phase 7 #2) — the full ingestion-jobs surface the ops-status chip
 * only ever teased (it shipped the newest 5 Failed for one-tap retry). Lists
 * every job filterable by status, on the shared DataTable, with the same retry
 * action the chip uses (admin/dispatcher-gated on its route; the button mirrors
 * that gate so lower roles never hit a 403 dead end).
 */
export default function JobsPage() {
  const { data: me } = useMe();
  const [tab, setTab] = useState<JobsTab>("jobs");
  const [status, setStatus] = useState<JobStatus | "all">("all");
  const canViewActivity = canViewRecordedActivity(me?.role);
  const activeTab: JobsTab = tab === "activity" && canViewActivity ? "activity" : "jobs";

  // Deep-linkable tab: /jobs?tab=activity opens Recorded activity for roles the
  // server will also allow. Jobs is the default, so it stays out of clean URLs.
  useUrlState<JobsTab>(
    "tab",
    tab === "jobs" ? null : tab,
    setTab,
    enumCodec<JobsTab>(["jobs", "activity"]),
    { mode: "push", defaultValue: "jobs" }
  );

  useEffect(() => {
    if (me?.role && tab === "activity" && !canViewActivity) setTab("jobs");
  }, [canViewActivity, me?.role, tab]);

  // Deep-linkable filter: /jobs?status=Failed. "all" is the default so it stays
  // OUT of the URL (clean URLs) — an absent param decodes to "all" via the null
  // branch below; enumCodec rejects any non-status value. REPLACE mode: a filter
  // tweak is a keystroke-level change that must NOT create a Back entry (the
  // primitive's stated convention), which also sidesteps push mode's need for a
  // defaultValue — and "all" is an app-side sentinel, not a JobStatus, so it
  // couldn't be a valid codec defaultValue anyway. On a cold deep-link the param
  // hydrates the filter; same-session filter changes just rewrite the URL.
  useUrlState<JobStatus>(
    "status",
    status === "all" ? null : status,
    (v) => setStatus(v ?? "all"),
    enumCodec<JobStatus>(["Failed", "Pending", "Processing", "Done"]),
    { mode: "replace" }
  );

  const { data, isLoading, error, refetch } = useJobs(
    status === "all" ? undefined : status,
    activeTab === "jobs"
  );
  const retry = useRetryJob();

  // Retry mirrors the server gate (/api/jobs/retry = admin/dispatcher, owner
  // bypasses) so lower roles don't see a button that 403s.
  const canRetry =
    me?.role === "owner" || me?.role === "admin" || me?.role === "dispatcher";

  const handleRetry = (id: string) => {
    retry.mutate(id, {
      onSuccess: () => toast.success("Document queued for processing."),
      onError: (e) => toast.error(e.message),
    });
  };

  const columns = useMemo<ColumnDef<Job, unknown>[]>(
    () => [
      {
        accessorKey: "filename",
        header: "File",
        meta: { mobilePriority: 1 },
        cell: ({ row }) => (
          <span className="text-sm font-medium text-foreground truncate block max-w-[240px]">
            {row.original.filename || `${row.original.kind} upload`}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        meta: { mobilePriority: 2 },
        cell: ({ row }) => (
          <Badge variant={STATUS_VARIANT[row.original.status] ?? "neutral"}>
            {row.original.status}
          </Badge>
        ),
      },
      {
        accessorKey: "attempts",
        header: "Attempts",
        meta: { className: "text-right", cellClassName: "text-right tabular-nums" },
        cell: ({ row }) => `${row.original.attempts}/${row.original.maxAttempts}`,
      },
      {
        accessorKey: "lastError",
        header: "Last error",
        meta: { mobileHidden: true },
        cell: ({ row }) =>
          row.original.lastError ? (
            <span
              className="text-xs text-danger truncate block max-w-[320px]"
              title={row.original.lastError}
            >
              {row.original.lastError}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        accessorKey: "updatedAt",
        header: "Updated",
        meta: { mobileHidden: true, cellClassName: "text-xs text-muted-foreground whitespace-nowrap" },
        cell: ({ row }) => absoluteTime(row.original.updatedAt),
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        meta: { className: "text-right", cellClassName: "text-right" },
        cell: ({ row }) => {
          const job = row.original;
          return (
            <div className="flex items-center justify-end gap-2">
              {job.loadId && (
                <Button href={`/dispatch?load=${job.loadId}`} variant="ghost" size="sm">
                  Load
                  <ArrowSquareOut weight="bold" />
                </Button>
              )}
              {canRetry && job.status === "Failed" && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleRetry(job.id)}
                  isLoading={retry.isPending && retry.variables === job.id}
                >
                  <ArrowClockwise weight="bold" />
                  Retry
                </Button>
              )}
            </div>
          );
        },
      },
    ],
    // handleRetry/retry are stable enough; canRetry + pending id drive the render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canRetry, retry.isPending, retry.variables]
  );

  return (
    <AppShell>
      <div className="haulspan-page-frame space-y-4">
        <PageHeader
          title="Processing activity"
          description="Track document imports, review processing issues, and see recent activity."
        />

        <Tabs value={activeTab} onValueChange={(v) => setTab(v as JobsTab)}>
          <TabsList variant="pill" className="p-0.5 rounded-md border bg-muted/40 gap-0">
            <TabsTrigger
              value="jobs"
              className="h-8 px-3 rounded text-xs font-medium data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs hover:bg-transparent"
            >
              Documents
            </TabsTrigger>
            {canViewActivity ? (
              <TabsTrigger
                value="activity"
                className="h-8 px-3 rounded text-xs font-medium data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs hover:bg-transparent"
              >
                Recorded activity
              </TabsTrigger>
            ) : null}
          </TabsList>
          {canViewActivity ? (
            <TabsContent value="activity">
              <JobsRecordedActivity />
            </TabsContent>
          ) : null}
          <TabsContent value="jobs">
            {/* Status filter — segmented, deep-linked via ?status=. */}
            <div className="flex flex-wrap items-center gap-2">
              {FILTERS.map((f) => (
                <Button
                  key={f.value}
                  variant={status === f.value ? "default" : "outline"}
                  size="sm"
                  onClick={() => setStatus(f.value)}
                >
                  {f.label}
                </Button>
              ))}
            </div>

            {/* Overflow notice: server-side pagination is deferred repo-wide, so we
            fetch the newest JOBS_FETCH_LIMIT. If the org has more, say so rather
            than silently hiding them (the "every job" copy would otherwise lie).
            Narrow the status filter to reach older jobs in a given bucket. */}
            {!isLoading && !error && (data?.total ?? 0) > (data?.jobs.length ?? 0) && (
              <p className="text-xs text-muted-foreground">
                Showing the {data?.jobs.length} most recent of {data?.total} documents.
                Filter by status to narrow the list.
              </p>
            )}

            {isLoading ? (
              <Card className="p-0 overflow-hidden">
                <TableSkeleton rows={8} cols={5} />
              </Card>
            ) : error ? (
              <QueryError message={error.message} onRetry={() => void refetch()} />
            ) : (
              <Card className="p-0 overflow-hidden">
                <DataTable<Job>
                  columns={columns}
                  data={data?.jobs ?? []}
                  getRowId={(job) => job.id}
                  persistKey="jobs"
                  initialSort={[{ id: "updatedAt", desc: true }]}
                  pageSize={50}
                  emptyState={
                    <EmptyState
                      icon={Tray}
                      title={status === "all" ? "No documents processed yet" : `No ${status.toLowerCase()} documents`}
                      description={
                        status === "all"
                          ? "Import a rate confirmation or remittance to track its progress here."
                          : `No documents are currently in ${status.toLowerCase()} status.`
                      }
                    />
                  }
                />
              </Card>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </AppShell>
  );
}
