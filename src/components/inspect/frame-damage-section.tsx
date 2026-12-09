"use client";

/**
 * eBOL car-frame damage capture (S4 — TMA + BOL doc parity). ZERO SERVER
 * IMPORTS (C-8): only inspection-shared / vehicle-frames / request-json /
 * ui primitives. Sits ABOVE the existing list-only DamageSection (kept for
 * the same phase — this component ADDS graphical placement, it doesn't
 * replace the code/area/note capture path).
 *
 * Tap-to-place: a click/tap on the active view's SVG resolves the pointer
 * position via getBoundingClientRect (viewBox-relative, so it works at any
 * rendered size), clamps to 0.02..0.98, and opens an inline sheet (code +
 * area prefilled from the view label + note) whose [Place] POSTs
 * /api/inspect/damage with {code, area, note, view, x, y}. Markers from BOTH
 * phases render on every view; THIS phase's markers are tappable (confirm →
 * delete), the OTHER phase's are dimmed and inert. Marker numbering matches
 * the plain list section below (shared numbering = index within that phase's
 * damages array), so a driver can cross-reference "marker 3" against the list.
 */
import * as React from "react";
import { tmaToast as toast } from "@/components/tma/tma-toast";
import { requestJson } from "@/lib/hooks/request-json";
import { DAMAGE_CODES, DAMAGE_CODE_LIST, type DamageCode, type InspectionPhase } from "@/lib/inspection-shared";
import {
  DamageMarker,
  FRAME_COORD_MAX,
  FRAME_COORD_MIN,
  FRAME_VIEWS,
  VehicleFrame,
  clampNorm,
  frameBodyTypeFor,
  frameDims,
  type FrameView,
} from "@/lib/vehicle-frames";
import { Input } from "@/components/tma/tma-form-controls";
import { Button } from "@/components/tma/tma-button";
import type { InspectDamage } from "./damage-section";
import { TMA_TOUCH_TARGET_MIN } from "@/lib/tma/core/tokens";
// Telegram haptics: client-only, zero-server, self-no-ops outside a Telegram
// WebView (safe in plain-browser preview too).
import { useTmaPlatform } from "@/lib/tma/platform/provider";

/** A this-phase (or other-phase) damage projected onto one view, with its
 *  shared list number (index within its OWN phase's damages array). */
interface PlottedMarker {
  id: string;
  x: number;
  y: number;
  n: number;
}

function plotForView(damages: InspectDamage[], view: FrameView): PlottedMarker[] {
  return damages
    .map((d, i) => ({ d, n: i + 1 }))
    .filter(({ d }) => d.view === view && d.x != null && d.y != null)
    .map(({ d, n }) => ({ id: d.id, x: d.x as number, y: d.y as number, n }));
}

function PositionSlider({
  axis,
  direction,
  label,
  onChange,
  value,
}: {
  axis: "x" | "y";
  direction: "left" | "top";
  label: string;
  onChange: (value: number) => void;
  value: number;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className="flex flex-col gap-1" htmlFor={`frame-damage-${axis}`}>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <input
        id={`frame-damage-${axis}`}
        type="range"
        min={FRAME_COORD_MIN * 100}
        max={FRAME_COORD_MAX * 100}
        step={1}
        value={percent}
        aria-valuetext={`${percent}% from ${direction}`}
        onChange={(event) => onChange(Number(event.target.value) / 100)}
        className="h-11 w-full accent-primary"
      />
    </label>
  );
}

export function FrameDamageSection({
  token,
  phase,
  damages,
  otherPhaseDamages,
  vehicleType,
  onChanged,
}: {
  token: string;
  phase: InspectionPhase;
  /** Full damages array for THIS phase — used for shared numbering (index
   *  matches the plain list section) and to render this-phase markers. */
  damages: InspectDamage[];
  /** The other phase's damages, rendered dimmed/non-interactive on the same
   *  views for context (e.g. delivery sees where pickup already marked). */
  otherPhaseDamages?: InspectDamage[];
  vehicleType: string | null | undefined;
  onChanged: () => void;
}) {
  const platform = useTmaPlatform();
  const bodyType = frameBodyTypeFor(vehicleType);
  const [activeView, setActiveView] = React.useState<FrameView>("left");
  const [placing, setPlacing] = React.useState<{ x: number; y: number } | null>(null);
  const [code, setCode] = React.useState<DamageCode>("S");
  const [area, setArea] = React.useState("");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const svgRef = React.useRef<SVGSVGElement | null>(null);

  const activeLabel = FRAME_VIEWS.find((v) => v.value === activeView)?.label ?? activeView;
  const otherDamages = otherPhaseDamages ?? [];

  // Reset the placement sheet whenever the view tab changes (a sheet for the
  // old view makes no sense on a fresh view), then prefill area from the
  // NEW view's label.
  React.useEffect(() => {
    setPlacing(null);
  }, [activeView]);

  const openPlacingAt = (x: number, y: number) => {
    setPlacing({ x, y });
    setArea(activeLabel);
    setCode("S");
    setNote("");
  };

  const handleTap = (e: React.MouseEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const rawX = (e.clientX - rect.left) / rect.width;
    const rawY = (e.clientY - rect.top) / rect.height;
    platform.haptics.impact("light");
    openPlacingAt(clampNorm(rawX), clampNorm(rawY));
  };

  const place = async () => {
    if (!placing || saving) return;
    setSaving(true);
    try {
      await requestJson<{ damage: InspectDamage }>("/api/inspect/damage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          code,
          area: area.trim() || null,
          note: note.trim() || null,
          view: activeView,
          x: placing.x,
          y: placing.y,
        }),
      });
      setPlacing(null);
      onChanged();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't place damage marker";
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const removeMarker = async (id: string) => {
    if (typeof window !== "undefined" && !window.confirm("Delete this damage marker?")) return;
    try {
      await requestJson<{ ok: true }>(
        `/api/inspect/damage?token=${encodeURIComponent(token)}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      onChanged();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Couldn't remove marker";
      toast.error(message);
    }
  };

  const thisPhaseMarkers = plotForView(damages, activeView);
  const otherPhaseMarkers = plotForView(otherDamages, activeView);
  const otherPhaseLabel: InspectionPhase = phase === "Pickup" ? "Delivery" : "Pickup";

  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">Vehicle diagram</h2>

      {/* View tab strip — 44px effective touch targets. */}
      <div
        role="group"
        aria-label="Vehicle view"
        className="flex gap-1 overflow-x-auto rounded-md border border-border bg-muted/30 p-1"
      >
        {FRAME_VIEWS.map((v) => {
          const active = v.value === activeView;
          return (
            <button
              key={v.value}
              type="button"
              aria-pressed={active}
              onClick={() => {
                platform.haptics.selection();
                setActiveView(v.value);
              }}
              className={
                active
                  ? "h-11 shrink-0 rounded-md bg-background px-3 text-xs font-semibold text-foreground shadow-xs"
                  : "h-11 shrink-0 rounded-md px-3 text-xs font-medium text-muted-foreground"
              }
            >
              {v.label}
            </button>
          );
        })}
      </div>

      {/* One interactive <svg>: outline + both-phase markers + tap-catcher, all
          in the same coordinate space so getBoundingClientRect maps 1:1 to the
          viewBox regardless of rendered size. */}
      <div className="rounded-md border border-border bg-muted/10 p-2">
        <VehicleFrame
          bodyType={bodyType}
          view={activeView}
          interactive
          className="w-full touch-manipulation text-foreground"
        >
          <FrameCanvasBody
            dims={frameDims(bodyType, activeView)}
            thisPhaseMarkers={thisPhaseMarkers}
            otherPhaseMarkers={otherPhaseMarkers}
            phase={phase}
            otherPhaseLabel={otherPhaseLabel}
            onTap={handleTap}
            onTapMarker={removeMarker}
            svgRef={svgRef}
          />
        </VehicleFrame>
      </div>

      <Button
        type="button"
        variant="outline"
        className="h-11 w-full"
        onClick={() => {
          platform.haptics.impact("light");
          openPlacingAt(0.5, 0.5);
        }}
      >
        Position damage marker on {activeLabel}
      </Button>

      {placing && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-xs font-medium text-muted-foreground">Placing marker on {activeLabel}</p>
          <div className="grid grid-cols-2 gap-3">
            <PositionSlider
              axis="x"
              direction="left"
              label="Horizontal position"
              value={placing.x}
              onChange={(x) =>
                setPlacing((current) => (current ? { ...current, x } : current))
              }
            />
            <PositionSlider
              axis="y"
              direction="top"
              label="Vertical position"
              value={placing.y}
              onChange={(y) =>
                setPlacing((current) => (current ? { ...current, y } : current))
              }
            />
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Damage code</span>
            <select
              value={code}
              onChange={(e) => setCode(e.target.value as DamageCode)}
              className="h-11 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {DAMAGE_CODE_LIST.map((c) => (
                <option key={c} value={c}>
                  {c} — {DAMAGE_CODES[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1" htmlFor="frame-damage-area">
            <span className="text-xs font-medium text-muted-foreground">Area</span>
            <Input
              id="frame-damage-area"
              uiSize="lg"
              value={area}
              onChange={(e) => setArea(e.target.value)}
              maxLength={120}
            />
          </label>
          <label className="flex flex-col gap-1" htmlFor="frame-damage-note">
            <span className="text-xs font-medium text-muted-foreground">Note</span>
            <Input
              id="frame-damage-note"
              uiSize="lg"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional detail"
              maxLength={500}
            />
          </label>
          <div className="flex gap-2 pt-1">
            <Button type="button" className="h-11 flex-1" onClick={place} isLoading={saving}>
              Place
            </Button>
            <Button type="button" variant="outline" className="h-11" onClick={() => setPlacing(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Tap the vehicle or use Position marker · circles = pickup, squares = delivery
      </p>
    </section>
  );
}

/**
 * The interactive body rendered INSIDE VehicleFrame's <svg> (as `children`):
 * a transparent tap-catching rect sized to the view's viewBox, this-phase
 * markers (clickable → confirm delete), and other-phase markers (dimmed,
 * inert). Kept as an inner, non-exported component purely to scope the
 * tap-handler closures to FrameDamageSection's state.
 */
function FrameCanvasBody({
  dims,
  thisPhaseMarkers,
  otherPhaseMarkers,
  phase,
  otherPhaseLabel,
  onTap,
  onTapMarker,
  svgRef,
}: {
  /** Intrinsic artwork dims of the active view (frameDims) — the click-catcher
   *  and every marker share the frame's real viewBox. */
  dims: { w: number; h: number };
  thisPhaseMarkers: PlottedMarker[];
  otherPhaseMarkers: PlottedMarker[];
  phase: InspectionPhase;
  otherPhaseLabel: InspectionPhase;
  onTap: (e: React.MouseEvent<SVGRectElement>) => void;
  onTapMarker: (id: string) => void;
  svgRef: React.MutableRefObject<SVGSVGElement | null>;
}) {
  const [touchTargetRadius, setTouchTargetRadius] = React.useState(1);

  React.useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const updateTouchTargetRadius = () => {
      const rect = svg.getBoundingClientRect();
      const scale = Math.min(rect.width / dims.w, rect.height / dims.h);
      if (scale > 0) {
        const nextRadius = Math.min(
          TMA_TOUCH_TARGET_MIN / 2 / scale,
          dims.w / 2,
          dims.h / 2
        );
        setTouchTargetRadius((currentRadius) =>
          Math.abs(currentRadius - nextRadius) < 0.01
            ? currentRadius
            : nextRadius
        );
      }
    };

    updateTouchTargetRadius();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateTouchTargetRadius);
    if (observer) observer.observe(svg);
    else window.addEventListener("resize", updateTouchTargetRadius);
    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener("resize", updateTouchTargetRadius);
    };
  }, [dims.h, dims.w, svgRef]);

  return (
    <g
      ref={(g) => {
        svgRef.current = g?.ownerSVGElement ?? null;
      }}
    >
      {/* The click-catcher covers the full viewBox; markers sit on top so a
          tap on an existing marker resolves to the marker's own onClick first
          (SVG hit-testing is topmost-wins by paint order) and stops there. */}
      <rect
        x={0}
        y={0}
        width={dims.w}
        height={dims.h}
        fill="transparent"
        onClick={onTap}
      />
      {otherPhaseMarkers.map((m) => (
        <DamageMarker
          key={m.id}
          x={m.x}
          y={m.y}
          n={m.n}
          phase={otherPhaseLabel}
          dimmed
          width={dims.w}
          height={dims.h}
        />
      ))}
      {thisPhaseMarkers.map((m) => {
        const targetX = Math.min(
          dims.w - touchTargetRadius,
          Math.max(touchTargetRadius, m.x * dims.w)
        );
        const targetY = Math.min(
          dims.h - touchTargetRadius,
          Math.max(touchTargetRadius, m.y * dims.h)
        );
        return (
          <g
            key={m.id}
            role="button"
            tabIndex={0}
            aria-label={`Delete ${phase.toLowerCase()} damage marker ${m.n}`}
            onClick={(e) => {
              e.stopPropagation();
              onTapMarker(m.id);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.stopPropagation();
              onTapMarker(m.id);
            }}
            className="group cursor-pointer outline-none"
          >
            {/* Translate the token-sized screen radius into viewBox units and
                keep it inside the canvas, including for edge markers. */}
            <circle
              cx={targetX}
              cy={targetY}
              r={touchTargetRadius}
              fill="transparent"
              pointerEvents="all"
            />
            <DamageMarker x={m.x} y={m.y} n={m.n} phase={phase} width={dims.w} height={dims.h} />
            {/* A white halo plus a black core guarantees that at least one edge
                clears 3:1 over arbitrary light or dark vehicle artwork. */}
            <circle
              cx={m.x * dims.w}
              cy={m.y * dims.h}
              r={Math.max(12, Math.min(dims.w, dims.h) * 0.09)}
              fill="none"
              stroke="#fff"
              strokeWidth={6}
              vectorEffect="non-scaling-stroke"
              className="pointer-events-none opacity-0 group-focus-visible:opacity-100"
            />
            <circle
              cx={m.x * dims.w}
              cy={m.y * dims.h}
              r={Math.max(12, Math.min(dims.w, dims.h) * 0.09)}
              fill="none"
              stroke="#000"
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
              className="pointer-events-none opacity-0 group-focus-visible:opacity-100"
            />
          </g>
        );
      })}
    </g>
  );
}
