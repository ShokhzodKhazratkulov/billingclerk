/**
 * Car-frame schematic outlines (S4 — TMA capture + BOL doc, Ship.Cars Section B
 * parity). ZERO SERVER IMPORTS (defect class C-8): imported by a "use client"
 * component (frame-damage-section.tsx) AND the server-rendered BOL document
 * (inspection-document.tsx) — it must never pull in db/with-org/storage/qbo or
 * any transitive Node builtin. Consts, pure functions, and presentational JSX
 * only. Path DATA lives in the sibling vehicle-frames-paths.ts (kept separate
 * so this file — the renderer + helpers — stays well under the ~600 LOC
 * guideline once markers and both mirrored views are accounted for).
 *
 * Reference look: Ship.Cars / Super Dispatch BOL Section B — 5 simple line-art
 * schematic views (not detailed blueprints), damage markers placed on the
 * outline, legend distinguishing pickup (circle) vs delivery (rounded square).
 */
import * as React from "react";
import { FRAME_ART, frameArtSrc, type FrameArtView, type FrameBodyType } from "@/lib/vehicle-frames-paths";
import { FRAME_VIEW_LIST, type FrameViewValue, type InspectionPhase } from "@/lib/inspection-shared";
import { FRAME_VIEWS, clampNorm } from "@/lib/inspection-body-area";

export {
  frameBodyTypeFor,
  recognizeFrameBodyType,
  type FrameBodyType,
  type FrameBodyTypeRecognition,
} from "@/lib/vehicle-frames-paths";

/** The display list and the coordinate clamp live in inspection-body-area.ts —
 *  the driver's camera needs both and THIS file is unreachable from React
 *  Native (DOM <svg>, "@/lib/..." specifiers Metro does not map). Re-exported
 *  here so every existing web caller keeps its import path, exactly as this
 *  file already re-exports frameBodyTypeFor from vehicle-frames-paths.ts. */
export {
  FRAME_VIEWS,
  FRAME_COORD_MIN,
  FRAME_COORD_MAX,
  clampNorm,
} from "@/lib/inspection-body-area";

/** The 5 schematic views a BOL/TMA frame section renders, in display order.
 *  Re-exported alias of FrameViewValue (inspection-shared.ts owns the value
 *  list so validation.ts's zod schema and this renderer share one source). */
export type FrameView = FrameViewValue;

// Compile-time check that FRAME_VIEWS covers every FrameViewValue exactly —
// catches a value-list drift between inspection-shared.ts and the display
// list without needing a runtime test.
FRAME_VIEW_LIST satisfies readonly FrameView[];
FRAME_VIEWS satisfies readonly { value: FrameView; label: string }[];

/** Intrinsic artwork dimensions for a (bodyType, view) — the renderer's
 *  viewBox and every DamageMarker's width/height come from here. "right"
 *  reports the LEFT asset's dims (it's the same art, mirrored). */
export function frameDims(bodyType: FrameBodyType, view: FrameView): { w: number; h: number } {
  const artView: FrameArtView = view === "right" ? "left" : view;
  return FRAME_ART[bodyType][artView];
}

/**
 * One vehicle diagram (S6: professional line-art PNG embedded in an <svg>
 * canvas). `view` "right" is the SAME artwork as "left", mirrored via a group
 * transform — only one side is shipped per body type. `children` renders
 * INSIDE the <svg> after the artwork, so callers can layer damage markers
 * (or a tap-catcher) on top in the same coordinate space; marker x/y stay
 * normalized 0..1 exactly as with the old path-based frames.
 */
export function VehicleFrame({
  bodyType,
  view,
  className,
  interactive = false,
  children,
}: {
  bodyType: FrameBodyType;
  view: FrameView;
  className?: string;
  interactive?: boolean;
  children?: React.ReactNode;
}) {
  const isMirrored = view === "right";
  const sourceView: FrameArtView = isMirrored ? "left" : (view as FrameArtView);
  const { w, h } = FRAME_ART[bodyType][sourceView];

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className={className}
      role={interactive ? "group" : "img"}
      aria-label={`${bodyType} vehicle, ${view} view diagram`}
    >
      <g transform={isMirrored ? `scale(-1,1) translate(${-w},0)` : undefined}>
        <image href={frameArtSrc(bodyType, sourceView)} x={0} y={0} width={w} height={h} />
      </g>
      {children}
    </svg>
  );
}

/**
 * A damage marker positioned at normalized (x,y) within the frame's viewBox.
 * Shape encodes phase (Ship.Cars legend parity): circle = Pickup, rounded
 * square = Delivery. `n` is the shared list-numbering shown inside the shape
 * (the same index the damage entry has in its phase's full list). `dimmed`
 * lowers opacity for the OTHER phase's markers when both render on one view
 * (frame-damage-section.tsx); `interactive` adds pointer affordances (cursor)
 * for markers the caller wires a click handler onto via the wrapping element —
 * this component stays presentation-only and does not itself take a handler,
 * so it can be reused unchanged inside the (non-interactive) BOL document.
 */
export function DamageMarker({
  x,
  y,
  n,
  phase,
  dimmed = false,
  width = 200,
  height = 100,
}: {
  x: number;
  y: number;
  n: number;
  phase: InspectionPhase;
  dimmed?: boolean;
  width?: number;
  height?: number;
}) {
  const cx = clampNorm(x) * width;
  const cy = clampNorm(y) * height;
  const opacity = dimmed ? 0.45 : 1;
  const label = `${phase} damage marker ${n}`;
  // Marker geometry scales with the viewBox so its ON-SCREEN size stays the
  // same fraction of the diagram it was in the 200-wide path era (r 7/200).
  const scale = width / 200;
  const r = 7 * scale;
  const strokeW = 1.5 * scale;
  const fontSize = 8 * scale;

  return (
    <g opacity={opacity} aria-label={label}>
      {phase === "Pickup" ? (
        <circle cx={cx} cy={cy} r={r} fill="var(--background, #fff)" stroke="currentColor" strokeWidth={strokeW} />
      ) : (
        <rect
          x={cx - r}
          y={cy - r}
          width={r * 2}
          height={r * 2}
          rx={2 * scale}
          fill="var(--background, #fff)"
          stroke="currentColor"
          strokeWidth={strokeW}
        />
      )}
      <text
        x={cx}
        y={cy}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={fontSize}
        fontWeight={700}
        fill="currentColor"
        stroke="none"
      >
        {n}
      </text>
    </g>
  );
}
