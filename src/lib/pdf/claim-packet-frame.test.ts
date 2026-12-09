import { describe, expect, it } from "vitest";
import * as React from "react";
import { Circle, Rect } from "@react-pdf/renderer";
import { FRAME_ART } from "@/lib/vehicle-frames-paths";
import {
  PacketMarker,
  packetFrameDims,
  packetFrameTransform,
  packetMarkerGeometry,
  packetMarkerShape,
} from "./claim-packet-frame";

/**
 * §8.17 — the packet frame keeps the DOM renderer's contract: circle =
 * Pickup, rounded square = Delivery, the right view is the LEFT art under
 * `scale(-1,1)`, coordinates are clamped 0.02..0.98 into the artwork's
 * viewBox. react-pdf primitives are plain React elements until rendered to
 * a buffer, so the marker component is inspected as an element tree here
 * (vitest environment: node). NOTE: a `.test.tsx` file would silently not
 * run — vitest's include is `src/**\/*.test.ts` — so this is a `.test.ts`
 * using React.createElement.
 */
function elementTypes(node: React.ReactNode, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const child of node) elementTypes(child, out);
    return out;
  }
  if (React.isValidElement(node)) {
    out.push(node.type);
    const props = node.props as { children?: React.ReactNode };
    elementTypes(props.children, out);
  }
  return out;
}

describe("claim packet frame (react-pdf re-expression of vehicle-frames.tsx)", () => {
  it("a Pickup mark renders a Circle and a Delivery mark a Rect (the BOL legend)", () => {
    const pickup = PacketMarker({ mark: { id: "p", x: 0.3, y: 0.4, n: 1, phase: "Pickup" }, width: 880, height: 302 });
    const delivery = PacketMarker({ mark: { id: "d", x: 0.3, y: 0.4, n: 1, phase: "Delivery" }, width: 880, height: 302 });
    expect(elementTypes(pickup)).toContain(Circle);
    expect(elementTypes(pickup)).not.toContain(Rect);
    expect(elementTypes(delivery)).toContain(Rect);
    expect(elementTypes(delivery)).not.toContain(Circle);
    expect(packetMarkerShape("Pickup")).toBe("circle");
    expect(packetMarkerShape("Delivery")).toBe("rect");
  });

  it("the right view is the left artwork mirrored with scale(-1,1); every other view is untransformed", () => {
    expect(packetFrameTransform("right")).toBe("scale(-1,1)");
    for (const view of ["left", "front", "rear", "top"] as const) expect(packetFrameTransform(view)).toBeUndefined();
    expect(packetFrameDims("sedan", "right")).toEqual(FRAME_ART.sedan.left);
    expect(packetFrameDims("pickup", "front")).toEqual(FRAME_ART.pickup.front);
  });

  it("marker geometry clamps into 0.02..0.98 of the viewBox and scales with the artwork like the DOM marker (r 7/200)", () => {
    const g = packetMarkerGeometry(1.5, -1, 880, 302);
    expect(g.cx).toBeCloseTo(0.98 * 880, 6);
    expect(g.cy).toBeCloseTo(0.02 * 302, 6);
    expect(g.r).toBeCloseTo((7 * 880) / 200, 6);
    const mid = packetMarkerGeometry(0.5, 0.5, 200, 100);
    expect(mid).toMatchObject({ cx: 100, cy: 50, r: 7, strokeWidth: 1.5, fontSize: 8 });
  });
});
