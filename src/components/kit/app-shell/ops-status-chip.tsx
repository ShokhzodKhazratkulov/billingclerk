"use client";

/**
 * antd migration plan §5 P1 — ported 1:1 from the legacy
 * `src/components/app-shell.tsx` `OpsStatusChip`/`FailedJobsList` (P-TIER2.7:
 * the header-level "is anything silently broken" signal). Behavior,
 * queries, invalidation keys, role gating, and markup are UNCHANGED; the
 * only edit is swapping `@/components/kit/button` for the antd-native
 * `KitButton` adapter (BD-20) so this file never re-adds `ui/button` to the
 * antd-migration burndown guard's legacy-importer count.
 */
import React, { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowClockwise, ArrowRight } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { cn } from "@/lib/utils";
import { useRetryJob } from "@/lib/hooks/use-jobs";
import { useMe } from "@/lib/hooks/use-me";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/kit/popover";

type OpsStatus = {
  pendingJobs: number;
  failedJobs: number;
  recentFailed: {
    id: string;
    filename: string | null;
    kind: string;
    lastError: string | null;
    updatedAt: string;
  }[];
  lastJobDoneAt: string | null;
  lastQboSyncAt: string | null;
};

/** Coarse "2h ago" relative time — a glance-value, not a countdown. */
function relativeTime(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function absoluteTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

export function OpsStatusChip() {
  const [open, setOpen] = useState(false);
  // POST /api/jobs/retry is requireRole(["admin","dispatcher"]) (owner
  // bypasses) — mirror it so lower roles see the failed-jobs LIST (the signal)
  // but never a Retry button that would 403-toast "Forbidden" (dead end).
  const { data: me } = useMe();
  const canRetry = me != null && ["owner", "admin", "dispatcher"].includes(me.role);

  const { data, isError } = useQuery<OpsStatus>({
    queryKey: ["ops-status"],
    queryFn: async () => {
      const res = await fetch("/api/status/ops");
      if (!res.ok) throw new Error("Failed to load ops status");
      return res.json();
    },
    refetchInterval: 60_000,
    staleTime: 55_000,
  });

  // POST /api/jobs/retry requeues ONE dead-lettered job BY ID (idempotent,
  // org+status scoped). Shared with the /jobs table via useRetryJob so both
  // callers invalidate the SAME keys (['jobs'] + ['ops-status']).
  const retry = useRetryJob();

  if (isError) {
    return (
      <div role="status" aria-label="Operational status unavailable" className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-danger">
        <span className="size-1.5 shrink-0 rounded-full bg-destructive" />
        <span>Status unavailable</span>
      </div>
    );
  }
  if (!data) {
    return (
      <div role="status" aria-label="Checking operational status" className="flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground" />
        <span>Checking systems…</span>
      </div>
    );
  }

  const { pendingJobs, failedJobs, lastJobDoneAt, lastQboSyncAt } = data;
  const recentFailed = data.recentFailed ?? [];
  const freshest = lastQboSyncAt || lastJobDoneAt;

  const dotClass = failedJobs > 0 ? "bg-destructive" : pendingJobs > 0 ? "bg-warning-fill" : "bg-success-fill";
  const label =
    failedJobs > 0 ? `${failedJobs} failed job${failedJobs === 1 ? "" : "s"}` :
    pendingJobs > 0 ? `${pendingJobs} processing` :
    freshest ? `Synced ${relativeTime(freshest)}` : "Core checks normal";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <KitButton
          type="button"
          variant="ghost"
          aria-label="Operational status"
          className={cn(
            "h-8 max-w-[180px] shrink-0 gap-1.5 px-2.5 text-xs text-muted-foreground",
            open && "bg-muted text-foreground"
          )}
        >
          <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
          <span className="truncate">{label}</span>
        </KitButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        aria-label="Operational status details"
        className="w-72 p-3"
      >
          <p className="mb-2 text-2xs font-medium uppercase tracking-wide text-muted-foreground">
            Background jobs
          </p>
          <dl className="space-y-1.5 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Processing</dt>
              <dd className="font-medium tabular-nums">{pendingJobs}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Failed</dt>
              <dd className={cn("font-medium tabular-nums", failedJobs > 0 && "text-danger")}>{failedJobs}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Last job done</dt>
              <dd className="text-xs text-right">{absoluteTime(lastJobDoneAt)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Last QBO sync</dt>
              <dd className="text-xs text-right">{absoluteTime(lastQboSyncAt)}</dd>
            </div>
          </dl>

          {failedJobs > 0 && recentFailed.length > 0 && (
            <>
              <div className="my-3 border-t" role="separator" />
              <FailedJobsList
                jobs={recentFailed}
                total={failedJobs}
                canRetry={canRetry}
                onRetry={(id) =>
                  retry.mutate(id, {
                    onSuccess: () => toast.success("Requeued failed job."),
                    onError: (e: Error) => toast.error(e.message),
                  })
                }
                pendingId={retry.isPending ? (retry.variables ?? null) : null}
              />
            </>
          )}

          <div className="my-3 border-t" role="separator" />
          <Link
            href="/jobs"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex items-center justify-between gap-2 -mx-1 px-2 py-1.5 rounded-md text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            View all jobs
            <ArrowRight weight="bold" className="w-3.5 h-3.5" />
          </Link>
      </PopoverContent>
    </Popover>
  );
}

function FailedJobsList({
  jobs,
  total,
  canRetry,
  onRetry,
  pendingId,
}: {
  jobs: OpsStatus["recentFailed"];
  total: number;
  canRetry: boolean;
  onRetry: (id: string) => void;
  pendingId: string | null;
}) {
  return (
    <div className="space-y-2">
      {jobs.map((j) => (
        <div key={j.id} className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-medium truncate">{j.filename ?? j.kind}</p>
            {j.lastError && (
              <p className="text-2xs text-muted-foreground line-clamp-2" title={j.lastError}>
                {j.lastError}
              </p>
            )}
          </div>
          {canRetry && (
            <KitButton
              variant="outline"
              size="sm"
              className="shrink-0"
              isLoading={pendingId === j.id}
              disabled={pendingId !== null && pendingId !== j.id}
              onClick={() => onRetry(j.id)}
            >
              <ArrowClockwise className="w-4 h-4" weight="bold" />
              Retry
            </KitButton>
          )}
        </div>
      ))}
      {total > jobs.length && (
        <p className="text-2xs text-muted-foreground">
          Showing {jobs.length} most recent of {total} failed.
        </p>
      )}
    </div>
  );
}
