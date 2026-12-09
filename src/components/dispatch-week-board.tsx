"use client";

/**
 * Driver × Mon–Sun board over live loads. Unknown/inactive drivers remain
 * visible and Unassigned is last. UTC day helpers define membership and the
 * parent owns the routed week anchor. Drag commits driver/day/order in one
 * governed PUT. All displayed money is already-settled integer cents.
 * Mouse, delayed touch, and keyboard sensors keep click, scroll, and accessible
 * drag gestures distinct.
 */
import * as React from "react";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  KeyboardSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
  type Announcements,
} from "@dnd-kit/core";
import { CalendarBlank } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { operationalMoney } from "@/lib/load-money";
import {
  addDaysUTC,
  dayNumberUTC,
  formatDateUTC,
  toDayStringUTC,
} from "@/lib/date-utils";
import {
  useLoads,
  useDrivers,
  useCustomers,
  useCreateLoad,
  type Load,
} from "@/lib/hooks/use-loads";
import { EmptyState } from "@/components/empty-state";
import { IngestionSidebar } from "@/components/ingestion-sidebar";
import { DraggableWeekCard, WeekCardBody } from "@/components/dispatch-week-card";
import { DayHeaderCell, DayCell } from "@/components/dispatch-week-day-cell";
import { DriverAvatar } from "@/components/driver-avatar";
import { applyDispatchFilters, EMPTY_FILTERS, type DispatchFilters } from "@/lib/dispatch-filters";
import { DispatchWeekHeader } from "@/components/dispatch-week-header";
import { useLoadboardRoster } from "@/lib/hooks/use-loadboard-roster";
import {
  buildLoadboardLanes,
  LOADBOARD_UNASSIGNED as UNASSIGNED,
} from "@/lib/loadboard-roster-shared";
import { useBoardOrder } from "@/lib/hooks/use-board-order";
import { useDragScroll } from "@/lib/hooks/use-drag-scroll";
import { classifyNewLoadPlacement } from "@/lib/new-load-placement";
import { DispatchWeekRail } from "@/components/dispatch-week-rail";
import {
  boardOrderCandidates,
  boardCardDropId,
  parseBoardCardDropId,
  planBoardMove,
  sortBoardCellLoads,
} from "@/lib/load-board-order";
import { weekBoardTotals, EMPTY_LANE_TOTALS } from "@/lib/week-board-totals";
import { useMe } from "@/lib/hooks/use-me";
import {
  canCreateDispatchLoad,
  canUpdateDispatchLoad,
} from "@/lib/dispatch-week-signals";
import { pointerFirstCollision } from "@/lib/pointer-first-collision";
import { allowDispatchReassignment } from "@/components/dispatch-reassignment-feedback";
import { QueryError } from "@/components/kit/query-state";
import {
  cellKey,
  GRID_COLS,
  parseCellKey,
  screenReaderInstructions,
} from "@/components/dispatch-week-board-helpers";

export function DispatchWeekBoard({
  weekMonday,
  onWeekChange,
  onOpenLoad,
  filters = EMPTY_FILTERS,
}: {
  /** Monday 00:00 UTC anchoring the visible week. */
  weekMonday: Date;
  /** Pager intent: prev/next/this-week/arbitrary jump — the parent owns the anchor. */
  onWeekChange: (monday: Date) => void;
  /** Card click → LoadDrawer (the parent owns the drawer). */
  onOpenLoad: (id: string) => void;
  /** Driver/Dates/Broker/Lane field filters from the shared DispatchFilterBar —
   *  same predicate as Table/Board (lib/dispatch-filters), applied BEFORE the
   *  week-membership filter below so a filter narrows the grid, not just the
   *  fleet-wide list. Optional/defaulted so any other caller keeps working. */
  filters?: DispatchFilters;
}) {
  const {
    data: loads = [], isLoading: loadsLoading, error: loadsError, refetch: refetchLoads,
  } = useLoads();
  const {
    data: drivers = [], isLoading: driversLoading, error: driversError, refetch: refetchDrivers,
  } = useDrivers();
  // Broker directory for the quick-add sidebar's autocomplete (same reasoning
  // as NewLoadAction: ungated so the mount fetch isn't skipped).
  const {
    data: customers = [], error: customersError, refetch: refetchCustomers,
  } = useCustomers();
  const { data: me, error: meError, refetch: refetchMe } = useMe();
  const {
    data: roster, isLoading: rosterLoading, error: rosterError, refetch: refetchRoster,
  } = useLoadboardRoster();
  const canMutate = canUpdateDispatchLoad(me?.role);
  const canCreate = canCreateDispatchLoad(me?.role);
  const updateOrder = useBoardOrder();
  const boardScrollRef = React.useRef<HTMLDivElement>(null);
  // Trello-style left click-hold panning: a wide week has its horizontal
  // scrollbar below the fold on tall rosters, leaving a plain mouse no way to
  // scroll sideways (wheel translation is banned — it hijacks trackpads,
  // D-2026-0716-2). Cards/buttons are excluded, so dnd-kit drags still win.
  useDragScroll(boardScrollRef, !loadsLoading && !driversLoading && !rosterLoading);

  const [activeId, setActiveId] = React.useState<string | null>(null);
  // Empty-cell quick-add pre-fills its driver and pickup day.
  const [quickAdd, setQuickAdd] = React.useState<{ driverId?: string; pickupDate: string } | null>(null);
  const createLoad = useCreateLoad({
    onSuccess: (load) => {
      setQuickAdd(null);
      const placement = classifyNewLoadPlacement(load.pickupDate, weekMonday);
      if (placement.kind === "other-week") {
        const label = formatDateUTC(placement.weekMonday, { month: "short", day: "numeric" });
        toast.success("Load added outside the open week.", {
          action: { label: `View week of ${label}`, onClick: () => onWeekChange(placement.weekMonday) },
        });
      } else {
        toast.success(placement.kind === "holding" ? "Load added to the holding area." : "Load added.");
      }
    },
    onError: (e) => toast.error(e.message),
  });

  // The visible week: 7 UTC days from the Monday anchor, plus their canonical
  // YYYY-MM-DD strings (the cell-id / pickupDate wire format).
  const week = React.useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => addDaysUTC(weekMonday, i));
    return { days, dayStrs: days.map(toDayStringUTC), startNum: dayNumberUTC(weekMonday) };
  }, [weekMonday]);

  // Apply shared filters before week membership so every Dispatch mode agrees.
  const filteredLoads = React.useMemo(
    () => applyDispatchFilters(loads, filters),
    [loads, filters]
  );

  // UTC day membership; undated/unparseable loads remain in the rail below.
  const weekLoads = React.useMemo(() => {
    const out: Array<{ load: Load; dayIdx: number }> = [];
    for (const l of filteredLoads) {
      // Cancelled is terminal — same rule as the kanban board, and the money
      // reason is sharper here: a cancelled load's gross/cut/pay must not sit
      // in the rail, day footer, or weekly total (settlements will never pay
      // it — the rail would disagree with the driver's actual statement).
      if (l.status === "Cancelled") continue;
      if (!l.pickupDate) continue;
      const d = new Date(l.pickupDate);
      if (isNaN(d.getTime())) continue;
      const idx = dayNumberUTC(d) - week.startNum;
      if (idx >= 0 && idx <= 6) out.push({ load: l, dayIdx: idx });
    }
    return out;
  }, [filteredLoads, week]);

  // Undated rail (lost-load fix, #31579-66768): every non-Cancelled load with
  // no parseable pickupDate, regardless of which week is visible — it has no
  // day to be "in this week" or not, so it must always be reachable rather than
  // silently disappearing whenever the dispatcher pages away from today's week.
  const undatedLoads = React.useMemo(
    () =>
      filteredLoads.filter((l) => {
        if (l.status === "Cancelled") return false;
        if (!l.pickupDate) return true;
        return isNaN(new Date(l.pickupDate).getTime());
      }),
    [filteredLoads]
  );

  const loadById = React.useMemo(() => {
    const m = new Map<string, Load>();
    for (const { load } of weekLoads) m.set(load.id, load);
    for (const l of undatedLoads) m.set(l.id, l);
    return m;
  }, [weekLoads, undatedLoads]);
  const orderingLoads = React.useMemo(
    () => boardOrderCandidates(loads.filter((load) => load.status !== "Cancelled"), week.startNum),
    [loads, week.startNum]
  );

  // Lane order: the full active roster first (every active driver gets a row
  // even with zero loads — an empty row IS the signal the owner's sheet
  // surfaced: this truck has no freight this week), then inactive/unknown
  // drivers that still hold loads this week, then Unassigned DEAD LAST (owner
  // call: "real drivers first, Unassigned at the bottom" — it's the overflow
  // to-do lane, not the lane a dispatcher scans first). Driver order within
  // the roster is never touched here (API/alphabetical order stays); this only
  // decides which GROUP a driver's row falls into and where the Unassigned
  // row sits relative to those groups.
  const lanes = React.useMemo(
    () => buildLoadboardLanes(drivers, weekLoads.map(({ load }) => load), roster?.driverIds ?? null),
    [drivers, weekLoads, roster]
  );

  const visibleLoadCounts = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const { load } of weekLoads) {
      if (load.driverId) counts.set(load.driverId, (counts.get(load.driverId) ?? 0) + 1);
    }
    return counts;
  }, [weekLoads]);

  // Bucket cards into (lane, day) cells in one pass.
  const cells = React.useMemo(() => {
    const m = new Map<string, Load[]>();
    for (const { load, dayIdx } of weekLoads) {
      const k = cellKey(load.driverId ?? UNASSIGNED, week.dayStrs[dayIdx]);
      const arr = m.get(k);
      if (arr) arr.push(load);
      else m.set(k, [load]);
    }
    for (const [key, loads] of m) m.set(key, sortBoardCellLoads(loads));
    return m;
  }, [weekLoads, week]);

  const cellByLoadId = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const [cell, loads] of cells) for (const load of loads) map.set(load.id, cell);
    return map;
  }, [cells]);
  const dropCellId = React.useCallback((dropId: string) => {
    const cardId = parseBoardCardDropId(dropId);
    return cardId ? cellByLoadId.get(cardId) ?? dropId : dropId;
  }, [cellByLoadId]);
  const planDrop = React.useCallback((event: Pick<DragEndEvent, "active" | "over">) => {
    if (!event.over) return null;
    const cardId = parseBoardCardDropId(String(event.over.id));
    const { lane, day } = parseCellKey(dropCellId(String(event.over.id)));
    const translated = event.active.rect.current.translated;
    const after = Boolean(cardId && translated &&
      translated.top + translated.height / 2 > event.over.rect.top + event.over.rect.height / 2);
    return planBoardMove(orderingLoads, String(event.active.id), {
      lane, day, ...(cardId ? { beforeId: cardId, after } : {}),
    });
  }, [dropCellId, orderingLoads]);

  // Rollups: per-lane rail totals, per-day footer gross + load count, weekly
  // grand total — extracted to the pure, testable weekBoardTotals (P6:
  // reads each load's canonical operational money — Confirmed
  // LoadCompensation when present, legacy Financials otherwise — instead of
  // financials directly, so a split Order's new Load isn't zeroed out).
  // dayCount backs the header's per-day load-count signal (day-of-week pass).
  const totals = React.useMemo(
    () => weekBoardTotals(weekLoads, UNASSIGNED),
    [weekLoads]
  );

  // Sensors: MouseSensor with a 5px activation distance (so a plain click
  // never starts a drag → the card's onClick can open the drawer); TouchSensor
  // with the same press-and-hold config as the kanban sibling (250ms delay,
  // 8px tolerance — a distance constraint on touch makes taps too eager to
  // drag, so a phone tap opens the drawer and a vertical scroll gesture on a
  // card doesn't accidentally lift it); + KeyboardSensor for full keyboard
  // operability. Space-only pickup is the P6.5 open-vs-drag split: Enter is
  // reserved for OPENING the drawer (the card's own onKeyDown), so keyboard
  // users get both actions — the kanban's known gap where the sensor ate
  // Enter and cards could never be opened.
  const sensors = useSensors(
    // PointerSensor also accepts touch pointerdown, which fires before
    // touchstart in Chromium and prevents the delayed TouchSensor from ever
    // activating. MouseSensor keeps the two input paths disjoint.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      // Tab in `cancel`: without it, tabbing away mid-drag leaves a zombie drag
      // attached to a card that no longer has focus — the next Enter elsewhere
      // would open THAT drawer and commit the stray drop at once (review W-6).
      keyboardCodes: { start: ["Space"], cancel: ["Escape", "Tab"], end: ["Space", "Enter"] },
    })
  );

  // Human name for a droppable cell, for the announcements below — built from
  // the same lanes/days the board renders, so announcements never drift from
  // what's on screen.
  const cellLabel = React.useMemo(() => {
    const laneName: Record<string, string> = {};
    for (const l of lanes) laneName[l.key] = l.name;
    return (id: string): string => {
      const { lane, day } = parseCellKey(id);
      return `${laneName[lane] ?? "Unknown driver"} lane, ${formatDateUTC(day, { weekday: "short", month: "short", day: "numeric" })}`;
    };
  }, [lanes]);

  // Domain-specific DnD announcements/instructions — same pattern as the kanban:
  // load number + lane/day instead of dnd-kit's generic "draggable item <id>".
  const announcements: Announcements = React.useMemo(() => {
    const describe = (id: string): string => {
      const load = loadById.get(id);
      return load ? `load ${load.loadNumber || id}` : `load ${id}`;
    };
    return {
      onDragStart: ({ active }) => `Picked up ${describe(String(active.id))}.`,
      onDragOver: (event) => {
        if (!event.over) return `${describe(String(event.active.id))} is no longer over a droppable cell.`;
        const target = parseBoardCardDropId(String(event.over.id));
        const position = planDrop(event)?.boardPositions.find(({ id }) => id === String(event.active.id))?.position;
        return `${describe(String(event.active.id))} is over ${cellLabel(dropCellId(String(event.over.id)))}${target ? ` near ${describe(target)}` : ""}${position ? `, pickup position ${position}` : ""}.`;
      },
      onDragEnd: (event) => {
        if (!event.over) return `${describe(String(event.active.id))} was dropped outside any cell. No change made.`;
        const position = planDrop(event)?.boardPositions.find(({ id }) => id === String(event.active.id))?.position;
        return `${describe(String(event.active.id))} was dropped on ${cellLabel(dropCellId(String(event.over.id)))}${position ? ` at pickup position ${position}` : ""}.`;
      },
      onDragCancel: ({ active }) => `Dragging ${describe(String(active.id))} was cancelled.`,
    };
  }, [loadById, cellLabel, dropCellId, planDrop]);

  const handleDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const handleDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    // One in-flight board move at a time. TanStack serializes mutationFn by
    // scope, but onMutate callbacks are immediate; admitting another drag here
    // lets an earlier failure restore over the queued optimistic layout.
    if (updateOrder.isPending) {
      toast.error("Wait for the current board move to finish.");
      return;
    }
    const overId = e.over?.id;
    if (overId == null) return; // dropped outside any cell → no-op
    const plan = planDrop(e);
    if (!plan) return;
    if (plan.driverId !== undefined &&
      !allowDispatchReassignment(loadById.get(plan.id), plan.driverId)) return;
    updateOrder.mutate(plan);
  };

  const todayNum = dayNumberUTC(new Date());
  const activeLoad = activeId ? loadById.get(activeId) ?? null : null;

  const header = (
    <DispatchWeekHeader
      weekMonday={weekMonday}
      weekEnd={week.days[6]}
      onWeekChange={onWeekChange}
      drivers={drivers}
      rosterDriverIds={roster?.driverIds ?? null}
      visibleLoadCounts={visibleLoadCounts}
      unassignedCount={weekLoads.filter(({ load }) => !load.driverId).length}
    />
  );

  if (loadsLoading || driversLoading || rosterLoading) {
    // Skeleton lane rows (same pulse treatment as dispatch-board's loading
    // state). The pager stays live so week navigation isn't blocked.
    return (
      <div>
        {header}
        <div className="space-y-2" role="status" aria-busy="true" aria-label="Loading week board">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-20 rounded-lg bg-muted animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const queryError = loadsError ?? driversError ?? customersError ?? meError ?? rosterError;
  if (queryError) {
    return (
      <div>
        {header}
        <QueryError
          message={queryError.message}
          onRetry={() => {
            void Promise.all([
              refetchLoads(), refetchDrivers(), refetchCustomers(), refetchMe(), refetchRoster(),
            ]);
          }}
        />
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerFirstCollision}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
      accessibility={{ announcements, screenReaderInstructions }}
    >
      {header}

      {/* Undated loads have no day column. Keep their count visible across week
          paging; expand to inspect or drag any card onto a scheduled day. */}
      {undatedLoads.length > 0 && (
        <details className="mb-3 rounded-lg border border-warning/40 bg-warning-bg/30" role="region" aria-label="Open-week holding area">
          <summary className="cursor-pointer rounded-lg px-3 py-2 text-sm font-medium text-warning focus-visible:outline-2 focus-visible:outline-ring">
            Undated loads ({undatedLoads.length}) <span className="ml-2 text-xs font-normal text-muted-foreground">Pickup date needed</span>
          </summary>
          <p className="px-3 pb-2 text-xs text-muted-foreground">Drag onto a day to schedule, or open a load to edit.</p>
          <div className="flex gap-2 overflow-x-auto px-2 pb-2">
            {undatedLoads.map((load) => (
              <div key={load.id} className="w-[288px] shrink-0">
                <DraggableWeekCard
                  load={load}
                  dimmed={activeId === load.id}
                  onOpen={onOpenLoad}
                  canMutate={canMutate && !updateOrder.isPending}
                  showDriver
                />
              </div>
            ))}
          </div>
        </details>
      )}

      {/* The week grid scrolls horizontally inside its own container; the lane-
          label column stays sticky-left so a scrolled board still reads. */}
      <div
        ref={boardScrollRef}
        className="scrollbar-visible max-h-[65svh] scroll-pt-12 cursor-grab overflow-auto rounded-xl border bg-card outline-none focus-visible:ring-3 focus-visible:ring-ring"
        role="region"
        aria-label="Dispatch week board"
        // Keyboard users focus the scroller and arrow-key it sideways (axe
        // scrollable-region-focusable); the cards inside stay Tab-reachable.
        tabIndex={0}
      >
        <div className={cn("grid w-full min-w-[1688px]", GRID_COLS)}>
          {/* ── Header row ─────────────────────────────────────────────── */}
          <div className="sticky left-0 top-0 z-40 bg-surface-header border-b border-r border-border-strong px-3 py-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-foreground">Driver</span>
          </div>
          {week.days.map((day, i) => (
            <DayHeaderCell
              key={week.dayStrs[i]}
              day={day}
              // Index into a MONDAY-anchored week (week.days[0] is always the
              // Monday `weekMonday` names): 5=Saturday, 6=Sunday. Deliberately
              // NOT getUTCDay() — the loop index already encodes weekday
              // membership for this specific 7-day span, so there's no
              // day-math to get wrong.
              isWeekend={i === 5 || i === 6}
              isToday={dayNumberUTC(day) === todayNum}
              count={totals.dayCount[i] ?? 0}
            />
          ))}
          <div className="sticky top-0 z-30 border-b border-border-strong bg-surface-header px-3 py-2 text-right">
            <span className="text-xs font-semibold uppercase tracking-wide text-foreground">Weekly totals</span>
          </div>

          {/* ── Lane rows ──────────────────────────────────────────────── */}
          {lanes.map((lane) => {
            const t = totals.lane.get(lane.key) ?? EMPTY_LANE_TOTALS;
            return (
              <React.Fragment key={lane.key}>
                <div id={lane.driverId == null ? "dispatch-unassigned-lane" : undefined} tabIndex={lane.driverId == null ? -1 : undefined} className="sticky left-0 z-30 bg-surface-sunken border-b border-r border-border-strong px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {/* Unassigned keeps its amber text-only treatment (no id to
                        hash into a color); every real driver gets its avatar
                        chip so the lane reads as a driver identity, not just
                        a name string — same color as their cards' top strip. */}
                    {lane.driverId && <DriverAvatar driverId={lane.driverId} name={lane.name} size="md" />}
                    <div className="min-w-0">
                      <p className={cn(
                        "text-sm font-medium break-words",
                        lane.driverId == null ? "text-warning" : "text-foreground"
                      )}>
                        {lane.name}
                      </p>
                      {(lane.type || lane.inactive) && (
                        <p className="text-2xs text-muted-foreground truncate">
                          {lane.type}{lane.type && lane.inactive ? " · " : ""}{lane.inactive ? "Inactive" : ""}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                {week.dayStrs.map((dayStr, dayIdx) => {
                  const id = cellKey(lane.key, dayStr);
                  const cellCards = cells.get(id) ?? [];
                  // Per-driver DAILY gross (owner request #7): the missing cross
                  // between the rail's weekly lane totals and the footer's
                  // all-driver day totals. Same canonical grain as both of those
                  // (operationalMoney — Confirmed comp, else legacy financials).
                  const cellGross = cellCards.reduce(
                    (sum, load) => sum + (operationalMoney(load)?.gross ?? 0),
                    0
                  );
                  return (
                    <DayCell
                      key={id}
                      id={id}
                      label={cellLabel(id)}
                      grossCents={cellCards.length > 0 ? cellGross : null}
                      isWeekend={dayIdx === 5 || dayIdx === 6}
                      isToday={dayNumberUTC(week.days[dayIdx]) === todayNum}
                      canDrop={canMutate && !updateOrder.isPending}
                      onQuickAdd={canCreate ? () =>
                        setQuickAdd({
                          ...(lane.driverId && lane.quickAddDriver ? { driverId: lane.driverId } : {}),
                          pickupDate: dayStr,
                        }) : undefined
                      }
                    >
                      {cellCards.map((load, index) => (
                        <DraggableWeekCard
                          key={load.id}
                          load={load}
                          dimmed={activeId === load.id}
                          onOpen={onOpenLoad}
                          position={cellCards.length > 1 ? index + 1 : undefined}
                          dropTargetId={boardCardDropId(load.id)}
                          canMutate={canMutate && !updateOrder.isPending}
                        />
                      ))}
                    </DayCell>
                  );
                })}
                <DispatchWeekRail
                  totals={t}
                  laneName={lane.name}
                  driverId={lane.driverId}
                  periodStart={week.dayStrs[0]}
                  periodEnd={week.dayStrs[6]}
                />
              </React.Fragment>
            );
          })}

          {/* ── Empty week — keep the grid (drop targets + quick-add stay
                usable), state the zero inline above the footer. ─────────── */}
          {weekLoads.length === 0 && (
            <div className="col-span-full border-b border-border-strong">
              <EmptyState
                icon={CalendarBlank}
                title="No loads this week"
                description="Use + on any day to add one, or page to another week."
              />
            </div>
          )}

          {/* ── Footer row: per-day gross + the weekly grand total. ────── */}
          <div className="sticky left-0 z-10 bg-surface-header border-r border-border-strong px-3 py-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-foreground">Day gross</span>
          </div>
          {totals.day.map((gross, i) => (
            <div key={week.dayStrs[i]} className="border-r border-border-strong px-2 py-2 text-center">
              <span className="text-xs font-semibold text-foreground tabular-nums">
                {gross > 0 ? formatUSD(gross) : "—"}
              </span>
            </div>
          ))}
          <div className="px-3 py-2 flex items-baseline justify-between gap-2">
            <span className="text-2xs text-muted-foreground">Week</span>
            <span className="text-xs font-semibold text-foreground tabular-nums">{formatUSD(totals.grand)}</span>
          </div>
        </div>
      </div>

      {/* The lifted card renders above the grid's overflow, unclipped. */}
      <DragOverlay dropAnimation={null}>
        {activeLoad ? <WeekCardBody load={activeLoad} overlay draggable={canMutate} /> : null}
      </DragOverlay>

      {/* Quick-add sidebar — one IngestionSidebar instance owned here; `prefill`
          seeds the form with the clicked cell's driver + pickup day. */}
      <IngestionSidebar
        isOpen={quickAdd != null}
        onClose={() => setQuickAdd(null)}
        onSave={(data) => createLoad.mutate(data)}
        isSaving={createLoad.isPending}
        drivers={drivers}
        customers={customers}
        prefill={quickAdd ?? undefined}
      />
    </DndContext>
  );
}
