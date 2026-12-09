"use client";

import { useState } from "react";
import { ArrowSquareOut } from "@/components/kit/icons";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Card } from "@/components/kit/card";
import { QueryError, TableSkeleton } from "@/components/kit/query-state";
import { relativeTime } from "@/lib/audit-summary";
import {
  JOB_ACTIVITY_DAY_FILTERS,
  useJobsActivity,
  type JobActivityDays,
  type JobActivityEntry,
} from "@/lib/hooks/use-jobs";
import { enumCodec, useUrlState } from "@/lib/hooks/use-url-state";
import { auditActivitySourceLink } from "@/lib/audit-activity-source";

function actorLabel(entry: JobActivityEntry): string {
  return `${entry.userEmail ?? "system"}${entry.role ? ` · ${entry.role}` : ""}`;
}

function entityLabel(entry: JobActivityEntry): string | null {
  if (!entry.entityType && !entry.entityId) return null;
  if (!entry.entityId) return entry.entityType;
  if (!entry.entityType) return entry.entityId;
  return `${entry.entityType} · ${entry.entityId}`;
}

function absoluteTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function JobsRecordedActivity() {
  const [days, setDays] = useState<JobActivityDays>("30");

  useUrlState(
    "days",
    days === "30" ? null : days,
    setDays,
    enumCodec<JobActivityDays>(JOB_ACTIVITY_DAY_FILTERS),
    { mode: "replace" }
  );

  const {
    data,
    isLoading,
    error,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useJobsActivity(days);
  const entries = data?.pages.flatMap((page) => page.activity) ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-foreground">Recorded activity</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Audited operator, driver, and automated workflow changes, newest first.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2" aria-label="Recorded activity date range">
          {JOB_ACTIVITY_DAY_FILTERS.map((value) => (
            <Button
              key={value}
              variant={days === value ? "default" : "outline"}
              size="sm"
              onClick={() => setDays(value)}
            >
              {value === "all" ? "All activity" : `${value} days`}
            </Button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <Card className="p-0 overflow-hidden">
          <TableSkeleton rows={6} cols={4} />
        </Card>
      ) : error && entries.length === 0 ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : entries.length === 0 ? (
        <Card className="border-dashed bg-muted/20 px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            {days === "all" ? "No recorded activity yet." : `No recorded activity in the last ${days} days.`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">Try a longer range if you need older events.</p>
        </Card>
      ) : (
        <>
        <Card className="divide-y overflow-hidden p-0">
          {entries.map((entry) => {
            const entity = entityLabel(entry);
            const source = auditActivitySourceLink(entry);
            return (
              <article key={entry.id} className="space-y-2 px-4 py-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="neutral">{entry.action}</Badge>
                      {entity ? (
                        <span className="truncate text-sm font-medium text-foreground">
                          {entity}
                        </span>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">{actorLabel(entry)}</p>
                  </div>
                  <time
                    dateTime={entry.createdAt}
                    title={absoluteTime(entry.createdAt)}
                    className="shrink-0 text-xs text-muted-foreground"
                  >
                    {relativeTime(entry.createdAt)}
                  </time>
                </div>
                {entry.summary ? (
                  <p className="text-sm text-muted-foreground">{entry.summary}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">No field summary recorded.</p>
                )}
                {entry.route ? (
                  <p className="truncate text-xs text-muted-foreground">{entry.route}</p>
                ) : null}
                {source ? (
                  <Button href={source.href} variant="ghost" size="sm" className="w-fit px-0">
                    {source.label}
                    <ArrowSquareOut weight="bold" aria-hidden="true" />
                  </Button>
                ) : null}
              </article>
            );
          })}
        </Card>
        {isFetchNextPageError ? (
          <QueryError
            message="Older activity could not be loaded. Your current results are still shown."
            onRetry={() => void fetchNextPage()}
          />
        ) : null}
        {hasNextPage ? (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="outline"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
            >
              {isFetchingNextPage ? "Loading older activity…" : "Load older activity"}
            </Button>
          </div>
        ) : null}
        </>
      )}
    </div>
  );
}
