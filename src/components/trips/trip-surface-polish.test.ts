import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function text(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

/**
 * HS-10: Ant's `.ant-segmented-item-label` ships `overflow:hidden` plus the
 * shared text-ellipsis mixin and pins line-height to the control height, so the
 * `block` + `size="large"` builder mode toggle ellipsized BOTH labels at 375px.
 */
describe("Trip builder mode toggle at phone widths", () => {
  const drawer = text("src/components/trips/trip-builder-drawer.tsx");
  const antSegmentedStyle = text("node_modules/antd/lib/segmented/style/index.js");

  it("still faces the Ant rule this fix exists to override", () => {
    expect(antSegmentedStyle).toContain("const segmentedTextEllipsisCss = {");
    expect(antSegmentedStyle).toContain("overflow: 'hidden'");
  });

  it("lets both mode labels wrap instead of truncating", () => {
    expect(drawer).toContain("className={MODE_TOGGLE_LABEL_CLASS}");
    expect(drawer).toContain("[&_.ant-segmented-item-label]:!whitespace-normal");
    expect(drawer).toContain("[&_.ant-segmented-item-label]:!overflow-visible");
    expect(drawer).toContain("[&_.ant-segmented-item-label]:!leading-5");
    // A wrapped label must not collapse the 44px touch target.
    expect(drawer).toContain("[&_.ant-segmented-item-label]:!min-h-11");
    expect(drawer).toContain('label: "Build from freight"');
    expect(drawer).toContain('label: "Start flexible plan"');
  });
});

/**
 * HS-1: the board sent `?from=0002-08-26` straight into the query and matched
 * everything with no visible sign the filter had been dropped.
 */
describe("Trip board date filters are bounded and say so", () => {
  const board = text("src/components/trips/trip-command-board.tsx");

  it("normalizes both bounds through the one filter-day boundary", () => {
    expect(board).toContain("normalizeTripFilterDay(fromDay)");
    expect(board).toContain("normalizeTripFilterDay(toDay)");
    expect(board).toContain("tripFilterStartIso(tripFilterDay(fromState))");
    expect(board).toContain("tripFilterEndIso(tripFilterDay(toState))");
    // The raw day must never reach the query again.
    expect(board).not.toContain("tripFilterStartIso(fromDay");
    expect(board).not.toContain("tripFilterEndIso(toDay");
  });

  it("shows every clamp or rejection rather than filtering silently", () => {
    expect(board).toContain('tripFilterDayNotice(fromState, "Starts on or after")');
    expect(board).toContain('tripFilterDayNotice(toState, "Starts on or before")');
    expect(board).toContain("notices={filterNotices}");
    expect(board).toContain('<ul role="status"');
  });
});

/**
 * Bundle lens F1: `mapbox-gl/dist/mapbox-gl.css` (~40KB) was a static import in
 * the /trips segment layout, so every board visit paid for it even though the
 * JS is correctly lazy. The stylesheet now rides the SAME dynamic import.
 */
describe("Mapbox stylesheet shares the map's lazy boundary", () => {
  const layout = text("src/app/trips/layout.tsx");
  const map = text("src/components/trips/trip-route-map.tsx");

  it("no longer force-loads the stylesheet for the whole /trips segment", () => {
    expect(layout).not.toContain("mapbox-gl");
  });

  it("loads the stylesheet only where the library itself is loaded", () => {
    expect(map).toContain('import("mapbox-gl/dist/mapbox-gl.css")');
    expect(map).toMatch(
      /Promise\.all\(\[\s*import\("mapbox-gl"\),\s*import\("mapbox-gl\/dist\/mapbox-gl\.css"\)\.catch\(\(\) => null\),\s*\]\)/
    );
    // The stylesheet is still gated behind a usable public token.
    expect(map).toContain("if (!publicToken || !containerRef.current) return;");
  });

  it("does not report a failed stylesheet as a failed map", () => {
    expect(map).toContain('import("mapbox-gl/dist/mapbox-gl.css").catch(() => null)');
  });

  it("keeps the stylesheet a static import nowhere else in the app tree", () => {
    const offenders = [
      "src/app/trips/layout.tsx",
      "src/app/trips/page.tsx",
      "src/app/layout.tsx",
    ].filter((file) => text(file).includes('import "mapbox-gl'));
    expect(offenders).toEqual([]);
  });
});
