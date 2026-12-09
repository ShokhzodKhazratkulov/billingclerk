import { cn } from "@/lib/utils";
import { daysUntilDue, formatDateUTC } from "@/lib/date-utils";

/** Human relative window from daysUntilDue: positive = days remaining, 0 = today,
 *  negative = days late. null (no date) → an em-dash. */
function relativeWindow(days: number | null): string {
  if (days == null) return "—";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1) return `in ${days}d`;
  return `${Math.abs(days)}d late`;
}

/** "City, ST" → "City, ST" (kept compact); blank → em-dash. */
export function cityST(s: string | null | undefined): string {
  const v = s?.trim();
  return v || "—";
}

/** A date cell: the absolute day, plus a relative line coloured by urgency when
 *  this date is the load's ACTIVE window (late→red, at-risk→amber). */
export function dateCell(
  d: string | null | undefined,
  urgency: "late" | "at-risk" | "none",
  now: number
) {
  if (!d) return <span className="text-sm text-muted-foreground">—</span>;
  const rel = daysUntilDue(d, new Date(now));
  return (
    <div className="flex flex-col">
      <span className={cn("text-sm font-medium tabular-nums",
        urgency === "late" ? "text-destructive" : urgency === "at-risk" ? "text-warning" : "text-foreground")}>
        {formatDateUTC(d, { month: "short", day: "numeric" })}
      </span>
      {urgency !== "none" && <span className={cn("text-2xs",
        urgency === "late" ? "text-destructive" : "text-muted-foreground")}>
        {relativeWindow(rel)}
      </span>}
    </div>
  );
}
