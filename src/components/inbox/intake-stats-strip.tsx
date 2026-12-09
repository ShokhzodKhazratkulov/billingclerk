"use client";

/**
 * R12 — the intake stats strip (/decisions/evidence). Last-14-day daily GmailReconIngestion
 * counts, one tile per day. This is a VOLUME view, not a liveness oracle: zero business
 * mail is neutral. Schedule/receipt health owns absence alarms; only observed failed or
 * stuck rows turn a tile red here.
 */
import { Card } from "@/components/kit/card";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { cn } from "@/lib/utils";
import { useIntakeStats, type IntakeDayStats } from "@/lib/hooks/use-recon-evidence-queue";

function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

function DayTile({ day }: { day: IntakeDayStats }) {
  const hasFailure = day.failed > 0 || day.stuck > 0;
  const needsReview = day.needsReview > 0;
  return (
    <div
      className={cn(
        "flex-1 min-w-[84px] rounded-lg border p-2.5 text-center",
        hasFailure
          ? "border-danger/50 bg-danger-bg"
          : needsReview
            ? "border-warning/40 bg-warning-bg"
            : "border-border"
      )}
      title={
        hasFailure
          ? `${day.day}: ${day.failed} failed, ${day.stuck} stuck`
          : needsReview
            ? `${day.day}: ${day.needsReview} need review`
            : `${day.day}: volume only; zero does not imply an outage`
      }
    >
      <div className="text-[11px] text-muted-foreground">{dayLabel(day.day)}</div>
      <div className={cn("text-lg font-semibold tabular-nums", hasFailure && "text-danger")}>
        {day.ingested}
      </div>
      <div className="text-[10px] text-muted-foreground leading-tight mt-1 space-y-0.5">
        <div>{day.collected} collected</div>
        <div>{day.skipped} skipped</div>
        {day.needsReview > 0 && <div className="text-warning">{day.needsReview} review</div>}
        {day.failed > 0 && <div className="text-danger">{day.failed} failed</div>}
        {/* finding 9: "Processing" (or any unrecognized status) as of this read — a row
            from days ago still here is a real stuck-in-flight signal. */}
        {day.stuck > 0 && <div className="text-danger">{day.stuck} stuck</div>}
      </div>
    </div>
  );
}

export function IntakeStatsStrip() {
  const { data, isLoading, error, refetch } = useIntakeStats();

  return (
    <Card className="p-4 space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-foreground">Intake — last 14 days</h2>
        <p className="text-xs text-muted-foreground">
          Gmail intake volume. Zero is neutral; completed system checks determine whether
          intake is current. Red means an observed failed or stuck row.
        </p>
      </div>
      {isLoading ? (
        <TableSkeleton rows={1} cols={14} />
      ) : error ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {(data?.days ?? []).map((d) => (
            <DayTile key={d.day} day={d} />
          ))}
        </div>
      )}
    </Card>
  );
}
