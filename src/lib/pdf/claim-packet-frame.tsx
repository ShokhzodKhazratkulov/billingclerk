import "server-only";
import * as React from "react";
import { Circle, G, Image, Rect, Svg, Text, View } from "@react-pdf/renderer";
import { FRAME_ART, type FrameArtView, type FrameBodyType } from "@/lib/vehicle-frames-paths";
import { clampNorm } from "@/lib/inspection-body-area";
import type { FrameViewValue, InspectionPhase } from "@/lib/inspection-shared";

/**
 * The car-frame diagram for the chargeback packet, re-expressed in
 * @react-pdf/renderer primitives (spec §0.5/§4.1). `src/lib/vehicle-frames.tsx`
 * emits DOM <svg>/<image> and paints `var(--background)`, which react-pdf
 * knows nothing about — so this keeps the SAME contract and re-draws it:
 *   - the same FRAME_ART viewBox per (bodyType, view);
 *   - "right" is the LEFT artwork mirrored — the same `scale(-1,1)` the DOM
 *     renderer uses, applied to the artwork ONLY (markers are never mirrored:
 *     x is always the fraction from the viewer's left, inspection-body-area.ts);
 *   - the same 0..1 normalization through `clampNorm`;
 *   - the same legend: circle = Pickup, rounded square = Delivery; `dimmed`
 *     lowers the opacity of origin marks the way the assess screen does.
 *
 * The PNG arrives as a data URI the packet reader loaded from public/frames
 * (never a network fetch inside the renderer). The pure helpers are exported
 * so `claim-packet-frame.test.ts` can pin the geometry and the legend without
 * rendering a buffer.
 */
export interface PacketMark {
  id: string;
  x: number;
  y: number;
  /** 1-based number within its OWN phase's list — the BOL's marker number. */
  n: number;
  phase: InspectionPhase;
  dimmed?: boolean;
}

export function packetFrameArtView(view: FrameViewValue): FrameArtView {
  return view === "right" ? "left" : view;
}

export function packetFrameDims(bodyType: FrameBodyType, view: FrameViewValue): { w: number; h: number } {
  return FRAME_ART[bodyType][packetFrameArtView(view)];
}

/** The artwork transform for a view — `scale(-1,1)` for the mirrored right side, none otherwise. */
export function packetFrameTransform(view: FrameViewValue): string | undefined {
  return view === "right" ? "scale(-1,1)" : undefined;
}

export function packetMarkerShape(phase: InspectionPhase): "circle" | "rect" {
  return phase === "Pickup" ? "circle" : "rect";
}

/** Marker geometry in viewBox units — the DOM DamageMarker's numbers (r 7/200). */
export function packetMarkerGeometry(x: number, y: number, width: number, height: number) {
  const scale = width / 200;
  return {
    cx: clampNorm(x) * width,
    cy: clampNorm(y) * height,
    r: 7 * scale,
    strokeWidth: 1.5 * scale,
    fontSize: 8 * scale,
    rx: 2 * scale,
  };
}

export function PacketMarker({ mark, width, height }: { mark: PacketMark; width: number; height: number }) {
  const g = packetMarkerGeometry(mark.x, mark.y, width, height);
  const opacity = mark.dimmed ? 0.45 : 1;
  return (
    <G opacity={opacity}>
      {packetMarkerShape(mark.phase) === "circle" ? (
        <Circle cx={g.cx} cy={g.cy} r={g.r} fill="#ffffff" stroke="#111111" strokeWidth={g.strokeWidth} />
      ) : (
        <Rect
          x={g.cx - g.r}
          y={g.cy - g.r}
          width={g.r * 2}
          height={g.r * 2}
          rx={g.rx}
          fill="#ffffff"
          stroke="#111111"
          strokeWidth={g.strokeWidth}
        />
      )}
      <Text x={g.cx} y={g.cy + g.fontSize * 0.35} textAnchor="middle" style={{ fontSize: g.fontSize, fontFamily: "Helvetica-Bold" }}>
        {String(mark.n)}
      </Text>
    </G>
  );
}

/**
 * One frame view: the PNG (mirrored for "right") under an SVG layer of marks
 * in the artwork's viewBox. `renderWidth` is the on-page width in points; the
 * height follows the artwork's aspect ratio.
 */
export function ClaimPacketFrame({
  bodyType,
  view,
  pngDataUri,
  marks,
  renderWidth,
}: {
  bodyType: FrameBodyType;
  view: FrameViewValue;
  pngDataUri: string;
  marks: readonly PacketMark[];
  renderWidth: number;
}) {
  const { w, h } = packetFrameDims(bodyType, view);
  const renderHeight = (renderWidth * h) / w;
  const transform = packetFrameTransform(view);
  return (
    <View style={{ width: renderWidth, height: renderHeight, position: "relative" }}>
      {/* eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image (statement-pdf.tsx precedent) */}
      <Image
        src={pngDataUri}
        style={{ width: renderWidth, height: renderHeight, ...(transform ? { transform } : {}) }}
      />
      <Svg viewBox={`0 0 ${w} ${h}`} style={{ position: "absolute", left: 0, top: 0, width: renderWidth, height: renderHeight }}>
        {marks.map((mark) => (
          <PacketMarker key={mark.id} mark={mark} width={w} height={h} />
        ))}
      </Svg>
    </View>
  );
}
