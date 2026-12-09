import { describe, expect, it } from "vitest";
import type {
  Active,
  ClientRect,
  CollisionDetection,
  DataRef,
  DroppableContainer,
} from "@dnd-kit/core";
import { pointerFirstCollision } from "./pointer-first-collision";

type CollisionArgs = Parameters<CollisionDetection>[0];

const rect = (left: number, top: number, width: number, height: number): ClientRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

function container(id: string, box: ClientRect): DroppableContainer {
  return {
    id,
    key: id,
    disabled: false,
    data: { current: undefined } as DataRef,
    node: { current: null },
    rect: { current: box },
  };
}

const active: Active = {
  id: "active",
  data: { current: undefined } as DataRef,
  rect: { current: { initial: null, translated: null } },
};

describe("pointerFirstCollision", () => {
  it("chooses the cell containing the pointer even when the dragged card still straddles its source", () => {
    const monday = container("monday", rect(0, 0, 184, 120));
    const tuesday = container("tuesday", rect(184, 0, 184, 120));
    const droppableRects: CollisionArgs["droppableRects"] = new Map([
      [monday.id, monday.rect.current!],
      [tuesday.id, tuesday.rect.current!],
    ]);

    const collisions = pointerFirstCollision({
      active,
      collisionRect: rect(20, 10, 168, 80),
      droppableContainers: [monday, tuesday],
      droppableRects,
      pointerCoordinates: { x: 220, y: 50 },
    });

    expect(collisions[0]?.id).toBe("tuesday");
  });

  it("returns no target for a pointer released outside the board", () => {
    const monday = container("monday", rect(0, 0, 184, 120));
    const collisions = pointerFirstCollision({
      active,
      collisionRect: rect(400, 400, 168, 80),
      droppableContainers: [monday],
      droppableRects: new Map([[monday.id, monday.rect.current!]]),
      pointerCoordinates: { x: 484, y: 440 },
    });

    expect(collisions).toEqual([]);
  });

  it("keeps closest-corner navigation for keyboard drags", () => {
    const monday = container("monday", rect(0, 0, 184, 120));
    const tuesday = container("tuesday", rect(184, 0, 184, 120));
    const collisions = pointerFirstCollision({
      active,
      collisionRect: rect(210, 10, 168, 80),
      droppableContainers: [monday, tuesday],
      droppableRects: new Map([
        [monday.id, monday.rect.current!],
        [tuesday.id, tuesday.rect.current!],
      ]),
      pointerCoordinates: null,
    });

    expect(collisions[0]?.id).toBe("tuesday");
  });
});
