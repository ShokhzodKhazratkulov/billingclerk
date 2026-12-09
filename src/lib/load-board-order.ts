import { dayNumberUTC, toDayStringUTC } from "@/lib/date-utils";
import { LOADBOARD_UNASSIGNED } from "@/lib/loadboard-roster-shared";

export interface BoardOrderLoad {
  id: string;
  driverId: string | null;
  pickupDate: string | null;
  boardPosition: number | null;
  createdAt: string;
}

export interface BoardPositionUpdate {
  id: string;
  position: number;
}

export interface BoardStateExpectation {
  id: string;
  position: number | null;
  driverId: string | null;
  pickupDay: string | null;
}

export interface BoardMovePlan {
  id: string;
  driverId?: string;
  pickupDate?: string;
  boardPositions: BoardPositionUpdate[];
  expectedBoardState: BoardStateExpectation[];
}

export interface BoardMoveTarget {
  lane: string;
  day: string;
  beforeId?: string;
  after?: boolean;
}

export const BOARD_CARD_DROP_PREFIX = "board-card:";
export const boardCardDropId = (loadId: string) => `${BOARD_CARD_DROP_PREFIX}${loadId}`;
export const parseBoardCardDropId = (id: string): string | null =>
  id.startsWith(BOARD_CARD_DROP_PREFIX) ? id.slice(BOARD_CARD_DROP_PREFIX.length) : null;

function loadDay(load: BoardOrderLoad): string | null {
  if (!load.pickupDate) return null;
  const date = new Date(load.pickupDate);
  return Number.isNaN(date.getTime()) ? null : toDayStringUTC(date);
}

function loadCell(load: BoardOrderLoad): string | null {
  const day = loadDay(load);
  return day ? `${load.driverId ?? LOADBOARD_UNASSIGNED}|${day}` : null;
}

/** Unfiltered rows that can affect persisted ordering in the open week. */
export function boardOrderCandidates<T extends BoardOrderLoad>(loads: T[], weekStartDay: number): T[] {
  return loads.filter((load) => {
    const day = loadDay(load);
    return day == null || (dayNumber(day) >= weekStartDay && dayNumber(day) <= weekStartDay + 6);
  });
}

function dayNumber(day: string): number {
  return dayNumberUTC(new Date(`${day}T00:00:00.000Z`));
}

/** Explicit positions first; unpositioned legacy/new rows append by creation time. */
export function sortBoardCellLoads<T extends BoardOrderLoad>(loads: T[]): T[] {
  return [...loads].sort((a, b) => {
    if (a.boardPosition == null && b.boardPosition != null) return 1;
    if (a.boardPosition != null && b.boardPosition == null) return -1;
    if (a.boardPosition != null && b.boardPosition != null && a.boardPosition !== b.boardPosition) {
      return a.boardPosition - b.boardPosition;
    }
    const created = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return created || a.id.localeCompare(b.id);
  });
}

/** Plan one atomic same-cell or cross-cell insertion plus contiguous renumbering. */
export function planBoardMove(
  loads: BoardOrderLoad[],
  activeId: string,
  target: BoardMoveTarget
): BoardMovePlan | null {
  const active = loads.find((load) => load.id === activeId);
  if (!active || target.beforeId === activeId) return null;
  const sourceCell = loadCell(active);
  const targetCell = `${target.lane}|${target.day}`;
  const source = sourceCell
    ? sortBoardCellLoads(loads.filter((load) => loadCell(load) === sourceCell))
    : [active];
  const sourceWithout = source.filter((load) => load.id !== activeId);
  const sameCell = sourceCell === targetCell;
  const targetWithout = sameCell
    ? sourceWithout
    : sortBoardCellLoads(loads.filter((load) => loadCell(load) === targetCell));

  let insertAt = targetWithout.length;
  if (target.beforeId) {
    const targetIndex = targetWithout.findIndex((load) => load.id === target.beforeId);
    if (targetIndex >= 0) insertAt = targetIndex + (target.after ? 1 : 0);
  }
  const targetNext = [...targetWithout];
  targetNext.splice(insertAt, 0, active);

  if (sameCell && source.map((load) => load.id).join("|") === targetNext.map((load) => load.id).join("|")) {
    return null;
  }

  const boardPositions = sameCell
    ? targetNext.map((load, index) => ({ id: load.id, position: index + 1 }))
    : [
        ...sourceWithout.map((load, index) => ({ id: load.id, position: index + 1 })),
        ...targetNext.map((load, index) => ({ id: load.id, position: index + 1 })),
      ];
  const currentLane = active.driverId ?? LOADBOARD_UNASSIGNED;
  const currentDay = loadDay(active);
  const affectedIds = new Set(boardPositions.map(({ id }) => id));
  const expectedBoardState = loads
    .filter((load) => affectedIds.has(load.id))
    .map((load) => ({
      id: load.id,
      position: load.boardPosition,
      driverId: load.driverId,
      pickupDay: loadDay(load),
    }));
  return {
    id: active.id,
    ...(target.lane !== currentLane
      ? { driverId: target.lane === LOADBOARD_UNASSIGNED ? "" : target.lane }
      : {}),
    ...(target.day !== currentDay ? { pickupDate: target.day } : {}),
    boardPositions,
    expectedBoardState,
  };
}
