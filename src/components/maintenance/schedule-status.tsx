"use client";

/**
 * The one rendering of a schedule's derived status (badge + "next due"
 * phrase), shared by the unit panel, the /fleet list and the compliance
 * page so the three surfaces cannot disagree (REF §8 BORROW 2 — the same
 * fact in three places, ONE derivation).
 */
import { Badge } from "@/components/kit/badge";
import { formatDateUTC } from "@/lib/date-utils";
import type { ScheduleStatus } from "@/lib/maintenance/schedules-derive";
import { SCHEDULE_STATE_LABELS, type ScheduleState } from "@/lib/maintenance/vocabulary";

const VARIANT: Record<ScheduleState, "error" | "warning" | "success" | "neutral"> = { overdue: "error", "due-soon": "warning", ok: "success", unknown: "neutral" };

export function ScheduleStateBadge({ state }: { state: ScheduleState }) {
  return <Badge variant={VARIANT[state]}>{SCHEDULE_STATE_LABELS[state]}</Badge>;
}

export function nextDuePhrase(status: ScheduleStatus): string {
  const parts: string[] = [];
  if (status.daysRemaining !== null && status.dueOn) {
    parts.push(status.daysRemaining < 0 ? `${Math.abs(status.daysRemaining)}d overdue (${formatDateUTC(status.dueOn)})` : status.daysRemaining === 0 ? `due today` : `in ${status.daysRemaining}d (${formatDateUTC(status.dueOn)})`);
  }
  if (status.dueAtMiles !== null) {
    if (status.milesRemaining === null) parts.push(`at ${status.dueAtMiles.toLocaleString()} mi (no reading)`);
    else parts.push(status.milesRemaining < 0 ? `${Math.abs(status.milesRemaining).toLocaleString()} mi overdue` : `in ${status.milesRemaining.toLocaleString()} mi`);
  }
  return parts.length ? parts.join(" · ") : "Set a last-service date or odometer";
}

export function readingPhrase(status: ScheduleStatus): string | null {
  if (!status.reading) return null;
  const src = status.reading.source === "work-order" ? "work order" : status.reading.source === "dvir" ? "DVIR" : status.reading.source === "fuel" ? "fuel receipt" : "typed";
  return `${status.reading.miles.toLocaleString()} mi (${src}, ${formatDateUTC(status.reading.asOf)})`;
}
