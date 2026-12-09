"use client";

/**
 * Dispatch BOARD (P-DISPATCH.2/.3) — the kanban half of the dispatch screen, a
 * sibling to the table (DispatchBoard owns the Table⇄Board toggle + the shared
 * triage strip and feeds us the already-filtered `loads`). Two axes at once:
 *
 *   COLUMNS  = the active pipeline status (Pending → In Transit → Delivered).
 *   GROUPS = the driver, labelled inside each status column. Columns stack
 *   independently; labels must never imply horizontal swimlane alignment.
 *
 * Dragging a card:
 *   • to a different COLUMN  → status change (the governed PATCH /api/loads write)
 *   • to a different LANE    → driver reassign (same write path)
 *   • diagonally             → both, in one PATCH
 *   • back to its own cell   → no write.
 *
 * Drag is @dnd-kit/core (the stable, accessible DnD engine — replaced a hand-rolled
 * framer-motion rect-hit-test that had no keyboard support and stale-rect bugs).
 * dnd-kit owns the droppable rects, collision detection, the pointer/keyboard
 * sensors, and auto-scroll; we only declare droppable CELLS + draggable CARDS and
 * read `over.id` at drag-end. MouseSensor's 5px activation distance is what lets a
 * plain click still open the drawer (a real click never crosses the threshold, so it
 * never starts a drag). KeyboardSensor makes the whole board operable without a mouse
 * (Tab to a card, Space to lift, arrows to move, Space to drop) with screen-reader
 * announcements — a dispatcher requirement the framer-motion version couldn't meet.
 *
 * Cancelled is a terminal state, not a pipeline stage — those cards don't show on the
 * board (the table's "All" view still has them). Money is integer CENTS (AGENTS.md):
 * the rate + RPM read raw cents, format at the edge.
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
  useDraggable,
  useDroppable,
  type DragStartEvent,
  type DragEndEvent,
  type Announcements,
  type ScreenReaderInstructions,
} from "@dnd-kit/core";
import { Truck, ArrowRight, WarningCircle } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { operationalMoney } from "@/lib/load-money";
import { loadUrgency, rpmCents, windowCellCards, type CellWindow, type DispatchView } from "@/lib/cockpit-engine";
import { loadStatusAccentClass } from "@/lib/status-colors";
import { DriverAvatar } from "@/components/driver-avatar";
import type { Load } from "@/lib/hooks/use-loads";
import { useDragScroll } from "@/lib/hooks/use-drag-scroll";
import { DispatchPaymentBadge } from "@/components/dispatch-payment-badge";
import { pointerFirstCollision } from "@/lib/pointer-first-collision";
import { dispatchCardAccessibleSummary } from "@/lib/dispatch-card-a11y";

// Per-cell render cap: the board is for working current freight, not browsing
// history — a year of Delivered cards in one lane would blow up the DOM and
// bury the drag targets. Cells keep their CELL_CAP newest (by pickup date) and
// state the "+N older" remainder; full history lives in Table view.
const CELL_CAP = 15;

// The board's columns = the active pipeline. Order is the flow left→right; Cancelled
// is deliberately absent (it's terminal, not a stage).
const COLUMNS: Array<{ status: string; label: string }> = [
  { status: "Pending", label: "Pending" },
  { status: "InTransit", label: "In Transit" },
  { status: "Delivered", label: "Delivered" },
];

// A swimlane key: a driverId, or the sentinel for the unassigned lane. Using a
// distinct sentinel (not "") keeps "no driver" addressable as its own drop target.
const UNASSIGNED = "__unassigned__";

// A droppable cell id encodes (status, lane). Kept ASCII-simple so split() round-trips
// (driverIds are cuid/uuid — no "|" in them, so the split is unambiguous).
const cellId = (status: string, lane: string): string => `${status}|${lane}`;
const parseCellId = (id: string): { status: string; lane: string } => {
  const i = id.indexOf("|");
  return { status: id.slice(0, i), lane: id.slice(i + 1) };
};

// Word form of the urgency signal — the accent bar is color-only, this is its text
// equivalent for screen readers (and doubles as the DnD announcement vocabulary).
const URGENCY_LABEL: Record<"late" | "at-risk" | "none", string> = {
  late: "Late",
  "at-risk": "At risk",
  none: "On track",
};

export function DispatchBoardKanban({
  loads,
  drivers,
  onMove,
  onOpen,
  now,
  view,
  hasSearch,
  canMove,
}: {
  loads: Load[];
  drivers: Array<{ id: string; name: string; type?: string | null; status?: string | null }>;
  /** Commit a card's new column/lane. Only the fields that actually changed are
   *  passed (status and/or driverId), so a pure-status drag never rewrites driver. */
  onMove: (id: string, change: { status?: string; driverId?: string }) => void;
  onOpen: (id: string) => void;
  now: number;
  /** The active triage tab + whether a search is set — so the empty state can say
   *  "nothing in THIS view" vs "no loads at all", matching the table's copy. */
  view: DispatchView;
  hasSearch: boolean;
  /** Client mirror only; the governed API remains authoritative. */
  canMove: boolean;
}) {
  // The lifted card's id (drives the DragOverlay + the drag-time roster expansion).
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const dragActive = activeId != null;
  const boardScrollRef = React.useRef<HTMLDivElement>(null);
  // Trello-style left click-hold panning for plain mice (see week board note;
  // wheel translation is banned — D-2026-0716-2). Cards are excluded targets.
  useDragScroll(boardScrollRef);

  // Cancelled cards never appear on the board (terminal, not a pipeline stage).
  const boardLoads = React.useMemo(
    () => loads.filter((l) => l.status !== "Cancelled"),
    [loads]
  );

  const loadById = React.useMemo(() => {
    const m = new Map<string, Load>();
    for (const l of boardLoads) m.set(l.id, l);
    return m;
  }, [boardLoads]);

  const driverNameById = React.useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of drivers) m[d.id] = d.name;
    return m;
  }, [drivers]);

  // Which driver lanes currently hold a card in view — the resting lane set.
  const presentDriverIds = React.useMemo(() => {
    const present = new Set<string>();
    for (const l of boardLoads) if (l.driverId) present.add(l.driverId);
    return present;
  }, [boardLoads]);

  // The lanes to render: driver lanes first (in API/alphabetical order — this
  // loop never reorders `drivers`, only filters which ones get a lane), then
  // Unassigned LAST (owner call: real drivers are the fleet a dispatcher scans
  // first; Unassigned is the to-do overflow, not the headline). At rest we show
  // only drivers who HAVE a card in view (an empty roster of 40 drivers would bury
  // the board). But the board's whole point is drag-to-assign — and in the default
  // Unassigned tab NO assigned driver has a card, so a resting-only lane set leaves
  // nowhere to drop. So while a drag is in flight we EXPAND to the full active
  // roster, giving every driver a drop target; the extra lanes collapse back when the
  // drag ends. A card pointing at a now-deleted driver still gets a lane (never lost).
  // NOTE: nothing downstream indexes lane[0] as "the Unassigned lane" — every
  // consumer matches on the UNASSIGNED sentinel key, so this reorder is safe.
  const lanes = React.useMemo(() => {
    const keys: string[] = [];
    const seen = new Set<string>();
    const push = (k: string) => { if (!seen.has(k)) { seen.add(k); keys.push(k); } };
    for (const d of drivers) {
      if (presentDriverIds.has(d.id) || (dragActive && d.status !== "Inactive")) push(d.id);
    }
    for (const id of presentDriverIds) if (!driverNameById[id]) push(id);
    const driverLanes = keys.map((id) => ({ key: id, label: driverNameById[id] ?? "Unknown driver" }));
    return [...driverLanes, { key: UNASSIGNED, label: "Unassigned" }];
  }, [presentDriverIds, drivers, driverNameById, dragActive]);

  // Bucket cards into (status, lane) cells in one pass, then window each cell to
  // its CELL_CAP newest (windowCellCards). Column-header totals below stay
  // UNwindowed on purpose — the counts never lie; each cell shows its own
  // "+N older" remainder instead.
  const cells = React.useMemo(() => {
    const buckets = new Map<string, Load[]>();
    for (const l of boardLoads) {
      const k = cellId(l.status, l.driverId || UNASSIGNED);
      const arr = buckets.get(k);
      if (arr) arr.push(l);
      else buckets.set(k, [l]);
    }
    const m = new Map<string, CellWindow<Load>>();
    for (const [k, arr] of buckets) m.set(k, windowCellCards(arr, CELL_CAP));
    return m;
  }, [boardLoads]);

  // Per-column totals for the header (#cards + Σ rate cents).
  const columnTotals = React.useMemo(() => {
    const m: Record<string, { count: number; gross: number }> = {};
    for (const c of COLUMNS) m[c.status] = { count: 0, gross: 0 };
    for (const l of boardLoads) {
      if (m[l.status]) {
        m[l.status].count += 1;
        m[l.status].gross += operationalMoney(l)?.gross ?? 0;
      }
    }
    return m;
  }, [boardLoads]);

  // Sensors: MouseSensor with a 5px activation distance (so a plain click never
  // starts a drag → the card's onClick can open the drawer); TouchSensor with a
  // press-and-hold delay so on a phone a tap opens the drawer and a vertical
  // scroll gesture on a card doesn't accidentally lift it (delay+tolerance, NOT
  // distance — a distance constraint on touch makes taps too eager to drag);
  // KeyboardSensor with the open-vs-drag split (Space picks up, Enter is reserved
  // for the card's own onKeyDown to OPEN the drawer — the kanban's known a11y gap
  // where the raw sensor ate Enter and cards could never be opened by keyboard).
  const sensors = useSensors(
    // PointerSensor also accepts touch pointerdown before TouchSensor sees
    // touchstart, defeating the intended press-and-hold behavior.
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      // Tab in `cancel`: without it, tabbing away mid-drag leaves a zombie drag on
      // a card that no longer has focus — the next Enter elsewhere would open THAT
      // drawer and commit the stray drop at once (mirrors week-board review W-6).
      keyboardCodes: { start: ["Space"], cancel: ["Escape", "Tab"], end: ["Space", "Enter"] },
    })
  );

  // Column/lane labels by cell id, for announcements below — reused from the same
  // COLUMNS/lanes data the board renders, so an announcement never drifts from what's
  // on screen.
  const cellLabel = React.useMemo(() => {
    const statusLabel: Record<string, string> = {};
    for (const c of COLUMNS) statusLabel[c.status] = c.label;
    const laneLabel: Record<string, string> = {};
    for (const l of lanes) laneLabel[l.key] = l.label;
    return (id: string): string => {
      const { status, lane } = parseCellId(id);
      return `${statusLabel[status] ?? status}, ${laneLabel[lane] ?? "Unknown driver"} lane`;
    };
  }, [lanes]);

  // Domain-specific DnD announcements/instructions (@dnd-kit/accessibility is
  // installed; DndContext consumes its shapes via the `accessibility` prop) — replaces
  // dnd-kit's generic "draggable item <id>" copy with the load number + column/lane so
  // a screen-reader user gets the same story a sighted dispatcher gets from position.
  const screenReaderInstructions: ScreenReaderInstructions = React.useMemo(() => ({
    draggable:
      "To open a load card, press enter. To pick it up and move it, press space. " +
      "While dragging, use the arrow keys to move it between columns and driver lanes. " +
      "Press space or enter to drop, or escape to cancel.",
  }), []);
  const announcements: Announcements = React.useMemo(() => {
    const describe = (id: string): string => {
      const load = loadById.get(id);
      return load ? `load ${load.loadNumber || id}` : `load ${id}`;
    };
    return {
      onDragStart: ({ active }) => `Picked up ${describe(String(active.id))}.`,
      onDragOver: ({ active, over }) =>
        over
          ? `${describe(String(active.id))} is over ${cellLabel(String(over.id))}.`
          : `${describe(String(active.id))} is no longer over a droppable cell.`,
      onDragEnd: ({ active, over }) =>
        over
          ? `${describe(String(active.id))} was dropped on ${cellLabel(String(over.id))}.`
          : `${describe(String(active.id))} was dropped outside any cell. No change made.`,
      onDragCancel: ({ active }) => `Dragging ${describe(String(active.id))} was cancelled.`,
    };
  }, [loadById, cellLabel]);

  const handleDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const handleDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    if (!canMove) return;
    const overId = e.over?.id;
    if (overId == null) return; // dropped outside any cell → no-op
    const load = loadById.get(String(e.active.id));
    if (!load) return;
    const { status, lane } = parseCellId(String(overId));
    const curLane = load.driverId || UNASSIGNED;
    const change: { status?: string; driverId?: string } = {};
    if (status !== load.status) change.status = status;
    if (lane !== curLane) change.driverId = lane === UNASSIGNED ? "" : lane;
    if (change.status || change.driverId !== undefined) onMove(load.id, change);
  };

  if (boardLoads.length === 0) {
    // View/search-aware empty copy — mirrors the table's (a dispatcher must never be
    // told "no loads" when a tab/search merely filtered them all out).
    const title = hasSearch ? "No loads match your search"
      : view === "all" ? "No loads yet"
      : view === "unassigned" ? "Everything's assigned"
      : view === "delivered" ? "Nothing delivered yet"
      : "Nothing in transit";
    const sub = hasSearch ? "Clear the search to see the rest."
      : view === "all" ? "Add a load or scan a rate con to get started"
      : "Switch tabs to see other loads.";
    return (
      <div className="py-12 text-center">
        <Truck className="w-10 h-10 text-muted-foreground/40 mx-auto mb-4" weight="light" />
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground mt-2">{sub}</p>
      </div>
    );
  }

  const activeLoad = activeId ? loadById.get(activeId) ?? null : null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerFirstCollision}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
      accessibility={{ announcements, screenReaderInstructions }}
    >
      <div
        ref={boardScrollRef}
        className="scrollbar-visible cursor-grab overflow-x-auto rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring"
        // Keyboard users focus the scroller and arrow-key it sideways (axe
        // scrollable-region-focusable); a focusable element needs a name.
        role="region"
        aria-label="Dispatch board columns"
        tabIndex={0}
      >
        <div className="grid min-w-[864px] grid-cols-3 items-start gap-3">
          {COLUMNS.map((col) => {
            const tot = columnTotals[col.status];
            return (
              <div
                key={col.status}
                className="min-w-0 rounded-xl border border-border bg-surface-sunken"
                role="region"
                aria-label={`${col.label} — ${tot.count} ${tot.count === 1 ? "load" : "loads"}`}
              >
                {/* Column header — the stage + its load count and total rate. */}
                <div className="flex min-h-11 items-center justify-between gap-2 rounded-t-xl border-b border-border bg-surface-header px-3 py-2">
                  <div className="flex items-center gap-2">
                    <span className={cn("w-2 h-2 rounded-full", loadStatusAccentClass(col.status))} />
                    <span className="text-sm font-semibold text-foreground">{col.label}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{tot.count}</span>
                  </div>
                  <span className="shrink-0 text-right text-xs font-medium text-muted-foreground tabular-nums">{formatUSD(tot.gross)}</span>
                </div>

                {/* Every independent group names its driver. Empty groups appear
                    only during a drag, when they are useful assignment targets. */}
                <div
                  className="scrollbar-visible max-h-[max(18rem,calc(100dvh-18rem))] space-y-3 overflow-y-auto rounded-b-xl p-2 outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring"
                  role="region"
                  aria-label={`${col.label} load cards`}
                  tabIndex={0}
                >
                  {tot.count === 0 && !dragActive && (
                    <p className="px-1 py-5 text-sm text-muted-foreground">No {col.label.toLowerCase()} loads in this view.</p>
                  )}
                  {lanes.map((lane) => {
                    const cell = cells.get(cellId(col.status, lane.key));
                    if (!dragActive && !cell?.cards.length) return null;
                    return (
                      <DroppableCell
                        key={lane.key}
                        id={cellId(col.status, lane.key)}
                        laneLabel={lane.label}
                        isUnassigned={lane.key === UNASSIGNED}
                        driverId={lane.key === UNASSIGNED ? null : lane.key}
                        canDrop={canMove}
                        empty={!cell?.cards.length}
                      >
                        {(cell?.cards ?? []).map((load) => (
                          <DraggableCard
                            key={load.id}
                            load={load}
                            now={now}
                            dimmed={activeId === load.id}
                            onOpen={onOpen}
                            canMove={canMove}
                          />
                        ))}
                        {cell != null && cell.hidden > 0 && (
                          <p className="px-1 pb-1 text-2xs text-muted-foreground">
                            +{cell.hidden} older — see Table view
                          </p>
                        )}
                      </DroppableCell>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* The lifted card follows the cursor smoothly and renders ABOVE the columns'
          overflow (no clipping), and dnd-kit auto-scrolls the board near its edges. */}
      <DragOverlay dropAnimation={null}>
        {activeLoad ? <CardBody load={activeLoad} now={now} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}

/** A droppable (status × lane) cell. dnd-kit tracks its rect + hover via useDroppable;
 *  `isOver` paints the live drop highlight. */
function DroppableCell({
  id,
  laneLabel,
  isUnassigned,
  driverId,
  canDrop,
  empty,
  children,
}: {
  id: string;
  laneLabel: string;
  isUnassigned: boolean;
  /** The lane's driver id, or null for the Unassigned lane (which keeps its
   *  amber text treatment instead of a color chip — there's no id to hash). */
  driverId: string | null;
  canDrop: boolean;
  empty: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !canDrop });
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={`${laneLabel} lane`}
      className={cn(
        "min-w-0 rounded-lg transition-colors",
        empty && "min-h-20 border border-dashed border-border-strong p-2",
        isOver && "bg-surface-selected ring-2 ring-inset ring-primary"
      )}
    >
      <div className="mb-1.5 flex min-h-6 items-center gap-1.5 px-1">
          {driverId && <DriverAvatar driverId={driverId} name={laneLabel} size="sm" />}
          <span className={cn("min-w-0 break-words text-xs font-medium",
            isUnassigned ? "text-warning" : "text-muted-foreground")}>
            {laneLabel}
          </span>
      </div>
      {empty && <p className="px-1 text-xs text-muted-foreground">Drop to assign here</p>}
      <div className="space-y-2">{children}</div>
    </div>
  );
}

/** A draggable load card. useDraggable wires the drag handle/listeners; a plain click
 *  (which never crosses the 5px sensor threshold) falls through to onOpen → drawer. */
function DraggableCard({
  load,
  now,
  dimmed,
  onOpen,
  canMove,
}: {
  load: Load;
  now: number;
  dimmed: boolean;
  onOpen: (id: string) => void;
  canMove: boolean;
}) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({
    id: load.id,
    disabled: !canMove,
  });
  return (
    <div
      ref={setNodeRef}
      {...(canMove ? listeners : undefined)}
      {...(canMove ? attributes : undefined)}
      // dnd-kit's attributes already carry role="button" + tabIndex; restated so
      // the jsx-a11y rules can SEE them statically (the spread is opaque to lint).
      role="button"
      tabIndex={0}
      aria-label={dispatchCardAccessibleSummary(load, loadUrgency(load, now), load.vehicleCount ?? undefined)}
      onClick={() => onOpen(load.id)}
      // Open-vs-drag split: Enter-when-idle opens the drawer (the sensor no longer
      // eats Enter); everything else — including Enter MID-DRAG, which must DROP not
      // open — forwards to dnd-kit's own keydown handler. Mirrors dispatch-week-card.
      onKeyDown={(e) => {
        if ((e.key === "Enter" || (!canMove && e.key === " ")) && !isDragging) {
          e.preventDefault();
          onOpen(load.id);
          return;
        }
        if (canMove) {
          (listeners?.onKeyDown as ((ev: React.KeyboardEvent) => void) | undefined)?.(e);
        }
      }}
      // TouchSensor prevents touchmove only after its delayed activation. Native
      // touch action stays enabled so an ordinary swipe can scroll the page.
      className={cn(
        "rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring",
        (dimmed || isDragging) && "opacity-30"
      )}
    >
      <CardBody load={load} now={now} draggable={canMove} />
    </div>
  );
}

/** The card's visual body — shared by the in-place card and the DragOverlay clone so
 *  the lifted card looks identical to its resting state. */
function CardBody({
  load,
  now,
  overlay,
  draggable = true,
}: {
  load: Load;
  now: number;
  overlay?: boolean;
  draggable?: boolean;
}) {
  const urgency = loadUrgency(load, now);
  const gross = operationalMoney(load)?.gross ?? 0;
  const rpm = rpmCents(gross, load.distanceMiles);
  return (
    <div
      className={cn(
        "relative rounded-lg border border-border bg-card p-2.5 shadow-none select-none transition-colors",
        overlay
          ? "cursor-grabbing shadow-lg scale-[1.03]"
          : cn(draggable ? "cursor-grab" : "cursor-pointer", "hover:border-primary hover:shadow-raised")
      )}
    >
      {urgency !== "none" && (
        <span
          className={cn(
            "mb-2 inline-flex min-h-6 items-center gap-1 rounded-md px-2 text-2xs font-semibold",
            urgency === "late"
              ? "bg-danger-bg text-danger"
              : "bg-warning-bg text-warning"
          )}
        >
          <WarningCircle className="size-4" weight="fill" aria-hidden="true" />
          {URGENCY_LABEL[urgency]}
        </span>
      )}
      <div>
        <div className="flex items-start justify-between gap-2">
          <p className="min-w-0 break-words font-mono text-sm font-semibold text-foreground">{load.loadNumber || "—"}</p>
          <span className="text-sm font-semibold text-foreground tabular-nums shrink-0">{formatUSD(gross)}</span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5">
          <p className="min-w-0 break-words text-xs text-muted-foreground">{load.customerName}</p>
          <DispatchPaymentBadge paymentMethod={load.paymentMethod} showBill />
        </div>
        {load.delayReason && (
          <p title={load.delayReason} aria-label={`Delayed: ${load.delayReason}`} className="mt-1 flex items-center gap-1 text-2xs font-medium text-warning">
            <WarningCircle className="size-3" weight="fill" aria-hidden="true" /> Delayed
          </p>
        )}
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-1.5 text-xs text-foreground">
          <span className="min-w-0 break-words">{load.origin || "—"}</span>
          <ArrowRight className="size-4 text-muted-foreground shrink-0" weight="bold" />
          <span className="min-w-0 break-words">{load.destination || "—"}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          {(load.vehicleCount ?? 1) > 1 && <span>{load.vehicleCount} cars</span>}
          {load.distanceMiles != null && load.distanceMiles > 0 && <span>{load.distanceMiles.toLocaleString()} mi</span>}
          {rpm != null && <span className="font-medium text-foreground">{formatUSD(rpm)}/mi</span>}
        </div>
      </div>
    </div>
  );
}
