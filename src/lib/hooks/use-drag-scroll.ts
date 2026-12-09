"use client";

import { useEffect, type RefObject } from "react";

/** Movement below this distance stays a click; beyond it the gesture becomes a
 *  pan. Matches dnd-kit's PointerSensor activation distance (5px) closely so a
 *  gesture never reads as both a card drag and a board pan. */
export const PAN_THRESHOLD_PX = 4;

/** Elements a pan must never start on: real controls, and anything dnd-kit
 *  makes draggable (its attributes spread sets role="button" on cards). */
export const NON_PAN_TARGETS =
  'button, a, input, textarea, select, [role="button"], [contenteditable="true"], [data-no-pan]';

type PanScrollElement = Pick<HTMLElement, "scrollLeft" | "scrollTop">;

export type PanSession = {
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
  /** Previous pointer Y — the vertical remainder is applied incrementally to
   *  the PAGE when the container itself has no vertical overflow. */
  lastY: number;
  panning: boolean;
};

export function startPanSession(
  element: PanScrollElement,
  x: number,
  y: number
): PanSession {
  return {
    startX: x,
    startY: y,
    startLeft: element.scrollLeft,
    startTop: element.scrollTop,
    lastY: y,
    panning: false,
  };
}

/** Advance a pan session to pointer position (x, y). Scrolls the element once
 *  the threshold is crossed; returns whether the session is (now) panning. */
export function applyPanMove(
  element: PanScrollElement,
  session: PanSession,
  x: number,
  y: number
): boolean {
  const dx = x - session.startX;
  const dy = y - session.startY;
  if (!session.panning) {
    if (Math.hypot(dx, dy) < PAN_THRESHOLD_PX) return false;
    session.panning = true;
  }
  // Content follows the pointer (grab semantics): drag left → reveal right.
  element.scrollLeft = session.startLeft - dx;
  element.scrollTop = session.startTop - dy;
  return true;
}

/**
 * Trello-style left click-hold panning for a scroll container.
 *
 * Exists because a plain mouse has no native way to scroll a wide board whose
 * horizontal scrollbar sits below the fold: browsers only offer click-hold on
 * the scrollbar thumb itself, and wheel-to-horizontal translation is off the
 * table (it hijacks trackpad vertical scroll — D-2026-0716-2). Mouse-only by
 * design: touch pans natively, and dnd-kit's TouchSensor needs the gesture.
 *
 * A pan never starts on NON_PAN_TARGETS (controls + dnd-kit draggables), so
 * card drags and button clicks are untouched; below PAN_THRESHOLD_PX the
 * gesture stays a click. While panning the element carries
 * data-panning="true" (cursor + user-select styling hangs off it) and the
 * click that would fire on release is swallowed.
 */
export function useDragScroll<T extends HTMLElement>(
  ref: RefObject<T | null>,
  enabled = true
): void {
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;

    let session: PanSession | null = null;
    let pointerId = -1;

    const squelchClick = (event: MouseEvent) => {
      event.stopPropagation();
      event.preventDefault();
    };

    const endSession = (event: PointerEvent) => {
      if (!session || event.pointerId !== pointerId) return;
      if (session.panning) {
        // The pointerup of a pan still produces a click on whatever the
        // pointer ended over — swallow exactly that one.
        element.addEventListener("click", squelchClick, { capture: true, once: true });
        window.setTimeout(
          () => element.removeEventListener("click", squelchClick, true),
          0
        );
        if (element.hasPointerCapture(pointerId)) {
          element.releasePointerCapture(pointerId);
        }
      }
      element.removeAttribute("data-panning");
      session = null;
      pointerId = -1;
    };

    const onPointerDown = (event: PointerEvent) => {
      // Mouse only: touch scrolls natively and TouchSensor owns touch drags.
      if (event.button !== 0 || event.pointerType !== "mouse") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(NON_PAN_TARGETS)) return;
      session = startPanSession(element, event.clientX, event.clientY);
      pointerId = event.pointerId;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!session || event.pointerId !== pointerId) return;
      if (event.buttons === 0) {
        // Missed pointerup (released outside the window) — end, don't pan.
        endSession(event);
        return;
      }
      const wasPanning = session.panning;
      const dyStep = event.clientY - session.lastY;
      session.lastY = event.clientY;
      const panning = applyPanMove(element, session, event.clientX, event.clientY);
      if (panning && !wasPanning) {
        element.setPointerCapture(pointerId);
        element.setAttribute("data-panning", "true");
        // A 4px+ mouse drag has usually begun a text selection — drop it.
        window.getSelection()?.removeAllRanges();
      }
      // Unbounded boards keep their vertical extent on the page. Hand the
      // vertical drag component to the page only when this container has no
      // vertical overflow; bounded boards such as Week own both axes.
      if (panning && dyStep !== 0 && element.scrollHeight <= element.clientHeight) {
        window.scrollBy(0, -dyStep);
      }
    };

    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointermove", onPointerMove);
    element.addEventListener("pointerup", endSession);
    element.addEventListener("pointercancel", endSession);
    return () => {
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointermove", onPointerMove);
      element.removeEventListener("pointerup", endSession);
      element.removeEventListener("pointercancel", endSession);
      element.removeEventListener("click", squelchClick, true);
    };
  }, [enabled, ref]);
}
