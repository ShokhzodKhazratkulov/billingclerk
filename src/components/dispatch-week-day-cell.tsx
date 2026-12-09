"use client";

/**
 * Week board day-column cells — extracted from dispatch-week-board.tsx to
 * keep that file inside the repo's ~600-LOC budget. Two pieces:
 *   DayHeaderCell — one weekday's header (weekday+date, weekend/today tint,
 *                   day load count).
 *   DayCell       — a droppable (lane × day) cell: a compact, expandable card
 *                   stack, the full day subtotal, and quick-add.
 */
import * as React from "react";
import { useDroppable } from "@dnd-kit/core";
import { Plus } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";

/** One day's header cell (day-of-week pass): weekday+date, a weekend tint
 *  down the header (weaker signal, holds all week), today's tint (stronger,
 *  wins over weekend if both are true — extended from the pre-existing
 *  header-only treatment), and the day's load count so a dispatcher can scan
 *  a busy Friday vs a quiet Tuesday without counting cards. */
export function DayHeaderCell({
  day,
  isWeekend,
  isToday,
  count,
}: {
  day: Date;
  isWeekend: boolean;
  isToday: boolean;
  count: number;
}) {
  return (
    <div
      className={cn(
        "sticky top-0 z-30 border-b border-r border-border-strong bg-surface-header px-2 py-2 text-center",
        isWeekend && !isToday && "bg-surface-sunken",
        isToday && "shadow-[inset_0_-3px_0_var(--primary)]"
      )}
      aria-current={isToday ? "date" : undefined}
    >
      <div className="flex items-center justify-center gap-1">
        <span className={cn(
          "text-xs font-semibold tabular-nums",
          isToday ? "text-primary" : "text-foreground"
        )}>
          {formatDateUTC(day, { weekday: "short" })} {formatDateUTC(day, { month: "numeric", day: "numeric" })}
        </span>
        {count > 0 && (
          <span className="text-2xs text-muted-foreground tabular-nums" aria-label={`${count} ${count === 1 ? "load" : "loads"}`}>
            ({count})
          </span>
        )}
        {isToday && <span className="rounded-full bg-primary px-1.5 py-0.5 text-3xs font-semibold text-primary-foreground">Today</span>}
      </div>
    </div>
  );
}

/** A droppable (lane × day) cell. dnd-kit tracks its rect + hover via
 *  useDroppable; `isOver` paints the live drop highlight. setNodeRef stays on
 *  the OUTER cell so the droppable hit-region covers the full cell — including
 *  the footer/quick-add — and a drop resolves against the whole cell.
 *  Quick-add remains available on both empty and populated days. */
export function DayCell({
  id,
  label,
  grossCents,
  isWeekend,
  isToday,
  canDrop,
  onQuickAdd,
  children,
}: {
  id: string;
  label: string;
  /** This driver's gross for THIS day (integer cents, canonical grain), or
   *  null for an empty cell. Rendered as a fixed-position subtotal chip under
   *  the cards so the eye can run across a lane and read the driver's day-by-
   *  day gross without opening anything (owner request #7). Shown even for a
   *  single-card cell (it repeats the card's own number) — a consistent slot
   *  beats saving one line, scanning is the whole point. */
  grossCents: number | null;
  /** Sat/Sun column — subtle tint down the whole column, weaker than any
   *  selection/hover state and overridden by isToday if both are true. */
  isWeekend: boolean;
  /** Today's column — the header's tint extended to the full column. */
  isToday: boolean;
  /** Client mirror only; the PATCH route remains authoritative. */
  canDrop: boolean;
  onQuickAdd?: () => void;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !canDrop });
  const [expanded, setExpanded] = React.useState(false);
  const cards = React.Children.toArray(children);
  const visibleCards = expanded ? cards : cards.slice(0, 2);
  const stackId = React.useId();
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={label}
      className={cn(
        "group/cell min-h-[72px] border-b border-r bg-card p-1.5 space-y-1.5 transition-colors",
        isWeekend && !isToday && !isOver && "bg-surface-sunken",
        isToday && !isOver && "bg-surface-selected/40",
        isOver && "bg-surface-selected ring-2 ring-inset ring-primary"
      )}
    >
      {/* Keep every record available without making six quiet days as tall as
          one busy day. Totals and ordering still use the complete cell. */}
      <div id={stackId} className="space-y-1.5">
        {visibleCards}
      </div>
      {cards.length > 2 && <Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls={stackId}
        onClick={() => setExpanded((value) => !value)}
        className="w-full justify-start text-xs text-primary">
        {expanded ? "Show fewer" : `Show ${cards.length - 2} more`}
      </Button>}
      {grossCents != null && (
        <p className="flex items-baseline justify-between px-0.5 text-2xs tabular-nums">
          <span className="text-muted-foreground">Day</span>
          <span className="font-semibold text-muted-foreground">{formatUSD(grossCents)}</span>
        </p>
      )}
      {onQuickAdd && (
        <button
          type="button"
          onClick={onQuickAdd}
          aria-label={`Add load — ${label}`}
          className={cn(
            "flex min-h-8 w-full items-center justify-center gap-1 rounded-md py-1 text-xs",
            "text-muted-foreground transition-colors outline-none",
            "hover:bg-surface-header focus-visible:ring-2 focus-visible:ring-ring"
          )}
        >
          <Plus className="size-4" weight="bold" /> Add load
        </button>
      )}
    </div>
  );
}
