"use client";

/**
 * Ingestion-jobs list + retry (Phase 7 #2), backing the /jobs page. The list is
 * read-only (requireOrgSession); retry POSTs to the existing admin/dispatcher-
 * gated /api/jobs/retry. Mirrors the other query hooks — requestJson turns a 401
 * into the /login redirect.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

export type JobStatus = "Pending" | "Processing" | "Done" | "Failed";
export type JobActivityDays = "7" | "30" | "90" | "365" | "all";

export const JOB_ACTIVITY_DAY_FILTERS: JobActivityDays[] = ["7", "30", "90", "365", "all"];

/** One row as GET /api/jobs returns it (src/app/api/jobs/route.ts). */
export interface Job {
  id: string;
  status: string;
  kind: string;
  filename: string | null;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  loadId: string | null;
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
}

export interface JobsPage {
  jobs: Job[];
  total: number;
}

export interface JobActivityEntry {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  userEmail: string | null;
  role: string | null;
  summary: string | null;
  route: string | null;
  createdAt: string;
}

export interface JobsActivityPage {
  activity: JobActivityEntry[];
  days: number | "all";
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export const jobsKey = ["jobs"] as const;

/** Max rows we pull in one page load (matches the route's MAX_TAKE). Server-side
 *  pagination is deferred repo-wide (P4.6 trade-off); until then we fetch the
 *  newest MAX_TAKE and surface `total` so any overflow is visible, not silent. */
export const JOBS_FETCH_LIMIT = 200;

export function useJobs(status?: JobStatus, enabled = true) {
  return useQuery<JobsPage>({
    queryKey: [...jobsKey, status ?? "all"],
    queryFn: () => {
      const params = new URLSearchParams({ take: String(JOBS_FETCH_LIMIT) });
      if (status) params.set("status", status);
      return requestJson<JobsPage>(`/api/jobs?${params.toString()}`);
    },
    // Jobs churn on the worker's ~1-min cadence; keep it fresh-ish but not chatty.
    enabled,
    staleTime: 20_000,
    refetchInterval: 30_000,
  });
}

export function useJobsActivity(days: JobActivityDays, enabled = true) {
  return useInfiniteQuery<JobsActivityPage>({
    queryKey: [...jobsKey, "activity", days],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ days, take: "100" });
      if (typeof pageParam === "string" && pageParam) params.set("cursor", pageParam);
      return requestJson<JobsActivityPage>(`/api/jobs/activity?${params.toString()}`);
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
    staleTime: 30_000,
  });
}

export function useRetryJob() {
  const qc = useQueryClient();
  return useMutation<{ success: boolean; requeued: string }, Error, string>({
    mutationFn: (id) =>
      requestJson<{ success: boolean; requeued: string }>("/api/jobs/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      }),
    onSuccess: () => {
      // Requeue flips the row Failed → Pending; refetch every jobs view + the
      // ops chip's status (which counts failed/pending).
      qc.invalidateQueries({ queryKey: jobsKey });
      qc.invalidateQueries({ queryKey: ["ops-status"] });
    },
  });
}
