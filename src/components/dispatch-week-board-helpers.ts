import type { ScreenReaderInstructions } from "@dnd-kit/core";

// The unassigned lane's sentinel key matches the droppable-cell id contract.
// Lane keys never contain "|", so indexOf-split round-trips cleanly.
export const cellKey = (lane: string, day: string): string => `${lane}|${day}`;

export const parseCellKey = (id: string): { lane: string; day: string } => {
  const i = id.indexOf("|");
  return { lane: id.slice(0, i), day: id.slice(i + 1) };
};

// Day columns share spare workspace width; their readable minimum stays inside
// the board scroller on smaller screens. Every row uses the same column tracks.
export const GRID_COLS = "grid-cols-[176px_repeat(7,minmax(184px,1fr))_224px]";

export const screenReaderInstructions: ScreenReaderInstructions = {
  draggable:
    "Press enter to open a load. To pick up a load card, press space. " +
    "While dragging, use the arrow keys to move it between days, driver lanes, and pickup positions. " +
    "Press space or enter to drop, or escape to cancel.",
};
