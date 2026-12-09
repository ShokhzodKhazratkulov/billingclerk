import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("./trip-route-map.tsx", import.meta.url),
  "utf8"
);
const mapboxCss = readFileSync(
  new URL("../../../node_modules/mapbox-gl/dist/mapbox-gl.css", import.meta.url),
  "utf8"
);

describe("Trip route marker lifecycle contract", () => {
  it("updates selection without rebuilding every Mapbox marker", () => {
    expect(source).toContain(
      "const markersRef = React.useRef<Map<string, RouteMarkerEntry>>(new Map());"
    );
    expect(source).toContain("previous.element.className = routeMarkerClassName");
    expect(source).toContain("selected.element.className = routeMarkerClassName");
    expect(source).not.toContain(
      "[map, onSelectPoint, points, selectedPointId]"
    );
  });

  it("keeps marker click callbacks current without recreating markers", () => {
    expect(source).toContain("onSelectPointRef.current = onSelectPoint;");
    expect(source).toContain(
      "onSelectPointRef.current?.(point.id)"
    );
  });

  it("animates an inner button without replacing Mapbox's positioning classes", () => {
    expect(source).toContain('const markerRoot = document.createElement("div");');
    expect(source).toContain("markerRoot.append(button);");
    expect(source).toContain("element: markerRoot");
    expect(source).not.toContain("element: button, anchor");
  });

  it("keeps the live map container sized despite Mapbox's global position rule", () => {
    expect(mapboxCss).toMatch(/\.mapboxgl-map\{[^}]*position:relative/);
    expect(source).toContain(
      'style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}'
    );
  });
});
