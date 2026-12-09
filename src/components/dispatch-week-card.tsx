"use client";

/**
 * Compact load card for the dispatch WEEK board (Phase W) — extracted from
 * dispatch-week-board.tsx to keep both files inside the repo's ~600-LOC budget.
 *
 * A week-board cell is ~180px wide (a day column, not a 340px kanban column), so
 * this card is deliberately terser than the kanban's CardBody: a vehicle summary
 * with an accessible full vehicle list, route, gross, a Bill/COD
 * badge (the owner's loadboard tracked payment style per load — COD money is
 * chased differently than billed money), and the load number. Money is stored
 * integer CENTS and formatted only here via formatUSD (AGENTS.md) — no math
 * happens in this file.
 */
import * as React from "react";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ArrowRight, WarningCircle } from "@/components/kit/icons";
import { Select as AntdSelect } from "antd";
import { Button } from "@/components/kit/button";
import { toast } from "@/components/kit/toast";
import { cn } from "@/lib/utils";
import { formatUSD } from "@/lib/money";
import { operationalMoney } from "@/lib/load-money";
import { loadStatusAccentClass, loadStatusLabel } from "@/lib/status-colors";
import { useUpdateLoad, type Load } from "@/lib/hooks/use-loads";
import { weekCardSignals } from "@/lib/dispatch-week-signals";
import { DispatchPaymentBadge } from "@/components/dispatch-payment-badge";
import { dispatchCardAccessibleSummary } from "@/lib/dispatch-card-a11y";

/** Shared reading surface for the resting card and drag overlay. Controls are
 * siblings of the card's button, so they never overlap its identifier or nest
 * an interactive element inside another one. */
export function WeekCardBody({
  load, overlay, position, statusControl, draggable = true,
  showDriver = false,
}: {
  load: Load;
  overlay?: boolean;
  position?: number;
  statusControl?: boolean;
  draggable?: boolean;
  showDriver?: boolean;
}) {
  // Only this leg's vehicles, never the other driver's part of a split order.
  const vehicles = (load.order?.vehicles ?? []).filter((vehicle) => vehicle.assignedLoadId === load.id);
  const signals = weekCardSignals(load, new Date());
  return (
    <div className={cn(
      "relative min-w-0 rounded-lg border bg-card py-2 pl-3 pr-2 select-none transition-colors",
      statusControl && "rounded-b-none border-b-0",
      overlay ? "w-[208px] cursor-grabbing shadow-lg" : cn(draggable ? "cursor-grab" : "cursor-pointer", "hover:border-primary"),
      signals.overdue ? "border-destructive/60 bg-destructive/5" : signals.unassigned && "border-warning/60 bg-warning-bg/30"
    )}>
      <span aria-hidden="true" className={cn("absolute left-0 top-2 bottom-2 w-0.5 rounded-full", loadStatusAccentClass(load.status))} />
      <div className="flex items-start gap-1 text-xs font-semibold text-foreground">
        {position != null && <span className="shrink-0 text-muted-foreground tabular-nums"><span className="sr-only">Pickup position </span>{position}.</span>}
        <span className="min-w-0 break-words">{load.loadNumber || load.id}</span>
        {signals.overdue && <WarningCircle className="ml-auto size-3.5 shrink-0 text-destructive" weight="fill" aria-label="Overdue pickup" />}
      </div>
      {showDriver && <p className="mt-0.5 break-words text-xs text-muted-foreground">{load.driver?.name ?? "Unassigned"}</p>}
      <div className="mt-1 space-y-0.5 text-xs leading-4 text-foreground">
        {vehicles.length > 0 ? vehicles.slice(0, 1).map((vehicle) =>
          <p key={vehicle.id} className="break-words">{vehicle.vehicleInfo || "Vehicle details not set"}</p>
        ) : <p className="break-words">{load.vehicleInfo || "Vehicle details not set"}</p>}
      </div>
      <div className="mt-1 text-xs leading-4 text-muted-foreground">
        <p className="break-words">{load.origin || "Origin not set"}</p>
        <p className="flex items-start gap-1"><ArrowRight className="mt-0.5 size-3 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{load.destination || "Destination not set"}</span></p>
      </div>
      {load.delayReason && <p className="mt-1 text-xs text-warning" title={load.delayReason} aria-label={`Delayed: ${load.delayReason}`}>Delayed</p>}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1">
        {/* paymentMethod is the authoritative Bill/COD channel, not paymentTerms. */}
        <DispatchPaymentBadge paymentMethod={load.paymentMethod} showBill />
        <span className="text-xs font-semibold tabular-nums text-foreground">{formatUSD(operationalMoney(load)?.gross ?? 0)}</span>
      </div>
      {!statusControl && <p className="mt-1 text-xs text-muted-foreground">{loadStatusLabel(load.status)}{vehicles.length > 1 ? ` · ${vehicles.length} vehicles` : ""}</p>}
    </div>
  );
}

/** A draggable week-board card. useDraggable wires the drag listeners; a plain
 *  click (never crossing the PointerSensor's 5px threshold) falls through to
 *  onOpen → the parent-owned LoadDrawer.
 *
 *  Keyboard split (P6.5): the board's KeyboardSensor starts a drag on SPACE
 *  only, so ENTER is free to open the drawer — without the split the sensor
 *  eats both keys and keyboard users can move a card but never open it. Our
 *  onKeyDown handles Enter when idle and forwards everything else (and Enter
 *  MID-DRAG, which must drop, not open) to dnd-kit's own handler. */
export function DraggableWeekCard({
  load,
  dimmed,
  onOpen,
  position,
  dropTargetId,
  canMutate,
  showDriver = false,
}: {
  load: Load;
  dimmed: boolean;
  onOpen: (id: string) => void;
  position?: number;
  dropTargetId?: string;
  /** Client mirror only; the governed API remains authoritative. */
  canMutate: boolean;
  showDriver?: boolean;
}) {
  const { setNodeRef: setDragRef, attributes, listeners, isDragging } = useDraggable({
    id: load.id,
    disabled: !canMutate,
  });
  const { setNodeRef: setDropRef } = useDroppable({
    id: dropTargetId ?? `disabled:${load.id}`,
    disabled: !canMutate || !dropTargetId,
  });
  // THIS LEG's vehicles only (assignedLoadId filter, same as WeekCardBody) —
  // a split order's other-driver cars must not inflate this card's count.
  const vehicles = (load.order?.vehicles ?? []).filter(
    (vehicle) => vehicle.assignedLoadId === load.id
  );
  const vehicleCount = vehicles.length;
  const [expandedVehicles, setExpandedVehicles] = React.useState(false);
  const vehicleListId = React.useId();
  const updateStatus = useUpdateLoad();
  const setNodeRef = React.useCallback((node: HTMLElement | null) => {
    setDragRef(node);
    setDropRef(node);
  }, [setDragRef, setDropRef]);
  return (
    <div className="relative">
      <div
        ref={setNodeRef}
        {...(canMutate ? listeners : undefined)}
        {...(canMutate ? attributes : undefined)}
        // dnd-kit's attributes already carry role="button" + tabIndex; restated
        // so the jsx-a11y rules can SEE them statically (spread is opaque to it).
        role="button"
        tabIndex={0}
        // Multi-vehicle orders get their count prefixed here too — this
        // draggable wrapper's aria-label is what a screen reader announces on
        // focus, before it reaches the separate vehicle-list disclosure.
        aria-label={dispatchCardAccessibleSummary(
          load,
          weekCardSignals(load, new Date()).overdue ? "late" : "none",
          vehicleCount
        )}
        onClick={() => onOpen(load.id)}
        onKeyDown={(e) => {
          if (
            (e.key === "Enter" || (!canMutate && e.key === " ")) &&
            !isDragging
          ) {
            e.preventDefault();
            onOpen(load.id);
            return;
          }
          if (canMutate) {
            (listeners?.onKeyDown as ((ev: React.KeyboardEvent) => void) | undefined)?.(e);
          }
        }}
        // While THIS card is being dragged it renders in the DragOverlay, so dim
        // the in-place original to a ghost (keeping the slot stops the cell from
        // collapsing and the droppable rects from jumping mid-drag).
        // TouchSensor owns touchmove only after its delayed activation. Leaving
        // native touch action enabled lets a normal swipe scroll instead of
        // trapping the page on every card.
        className={cn(
          "rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring",
          (dimmed || isDragging) && "opacity-30"
        )}
      >
        <WeekCardBody
          load={load}
          position={position}
          statusControl={canMutate || vehicleCount > 1}
          draggable={canMutate}
          showDriver={showDriver}
        />
      </div>
      {(canMutate || vehicleCount > 1) && (
        // stopPropagation on pointerDown (not click/keyDown — antd's own Select
        // owns its click/keyboard interaction internally and would never see a
        // synthetic-stopped event fire its own handlers) keeps dnd-kit's drag
        // sensor from ever seeing this control's pointer-down, exactly like the
        // native <select> this replaces.
        <div
          className="flex items-center gap-1 rounded-b-lg border border-t-0 bg-card px-1 py-1"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {vehicleCount > 1 && <Button variant="ghost" size="sm" aria-expanded={expandedVehicles} aria-controls={vehicleListId}
            aria-label={`${expandedVehicles ? "Hide" : "Show"} ${vehicleCount} vehicles for load ${load.loadNumber || load.id}`}
            onClick={() => setExpandedVehicles((value) => !value)}
            className="shrink-0 px-1 text-xs text-primary">
            {vehicleCount} vehicles
          </Button>}
          {canMutate ? <AntdSelect
            value={load.status}
            aria-label={`Status for load ${load.loadNumber || load.id}`}
            disabled={updateStatus.isPending}
            size="small"
            variant="borderless"
            // Match the shared Select: a closing portal must not consume the
            // next Escape intended to cancel a keyboard drag or close a drawer.
            transitionName=""
            // Keep the current status readable while its menu is open.
            styles={{ content: { opacity: 1 } }}
            popupMatchSelectWidth={false}
            className="min-w-0 flex-1 text-xs"
            onChange={(value) => updateStatus.mutate(
              { id: load.id, status: value },
              { onError: (error) => toast.error(error.message) }
            )}
            options={[
              { value: "Pending", label: "Pending" },
              { value: "InTransit", label: "In transit" },
              { value: "Delivered", label: "Delivered" },
            ]}
          /> : <span className="ml-auto px-1 text-xs text-muted-foreground">{loadStatusLabel(load.status)}</span>}
        </div>
      )}
      {vehicleCount > 1 && <ul id={vehicleListId} hidden={!expandedVehicles} aria-label={`Vehicles for load ${load.loadNumber || load.id}`}
        className="space-y-1 rounded-b-lg border bg-card p-2 text-xs leading-4">
        {vehicles.map((vehicle) => <li key={vehicle.id} className="break-words">{vehicle.vehicleInfo || "Vehicle details not set"}</li>)}
      </ul>}
    </div>
  );
}
