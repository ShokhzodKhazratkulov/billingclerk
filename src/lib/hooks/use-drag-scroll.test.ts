import { describe, expect, it } from "vitest";
import {
  applyPanMove,
  PAN_THRESHOLD_PX,
  startPanSession,
  NON_PAN_TARGETS,
} from "./use-drag-scroll";

function scroller(scrollLeft = 200, scrollTop = 100) {
  return { scrollLeft, scrollTop };
}

describe("drag-scroll pan session", () => {
  it("snapshots the scroll origin at pointer-down", () => {
    const el = scroller(250, 40);
    const session = startPanSession(el, 500, 300);
    expect(session).toEqual({
      startX: 500,
      startY: 300,
      startLeft: 250,
      startTop: 40,
      lastY: 300,
      panning: false,
    });
  });

  it("stays a click below the threshold — no scrolling, not panning", () => {
    const el = scroller();
    const session = startPanSession(el, 500, 300);
    const panning = applyPanMove(el, session, 502, 301);
    expect(panning).toBe(false);
    expect(session.panning).toBe(false);
    expect(el.scrollLeft).toBe(200);
    expect(el.scrollTop).toBe(100);
  });

  it("pans both axes with grab semantics once the threshold is crossed", () => {
    const el = scroller(200, 100);
    const session = startPanSession(el, 500, 300);
    // Drag the content 30px right and 10px down → scroll offsets decrease.
    const panning = applyPanMove(el, session, 530, 310);
    expect(panning).toBe(true);
    expect(el.scrollLeft).toBe(170);
    expect(el.scrollTop).toBe(90);
  });

  it("keeps tracking from the ORIGINAL down-point, not move-to-move deltas", () => {
    const el = scroller(200, 100);
    const session = startPanSession(el, 500, 300);
    applyPanMove(el, session, 530, 300);
    applyPanMove(el, session, 440, 320);
    expect(el.scrollLeft).toBe(260); // 200 - (440 - 500)
    expect(el.scrollTop).toBe(80); // 100 - (320 - 300)
  });

  it("stays panning on a return to the origin (no threshold re-check)", () => {
    const el = scroller(200, 100);
    const session = startPanSession(el, 500, 300);
    applyPanMove(el, session, 530, 300);
    const stillPanning = applyPanMove(el, session, 500, 300);
    expect(stillPanning).toBe(true);
    expect(el.scrollLeft).toBe(200);
  });

  it("uses euclidean distance for the threshold (diagonal counts)", () => {
    const el = scroller();
    const session = startPanSession(el, 0, 0);
    expect(applyPanMove(el, session, 3, 3)).toBe(true); // hypot ≈ 4.24 ≥ 4
  });

  it("never lets a pan start on controls or dnd-kit draggables", () => {
    // dnd-kit's attributes spread sets role="button" on every draggable card;
    // the selector is what keeps card drags and real clicks out of the pan.
    for (const required of ["button", "a", '[role="button"]', "[data-no-pan]", "input"]) {
      expect(NON_PAN_TARGETS).toContain(required);
    }
  });

  it("keeps its activation threshold under dnd-kit's 5px sensor distance", () => {
    expect(PAN_THRESHOLD_PX).toBeLessThan(5);
  });
});
