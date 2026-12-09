import {
  closestCorners,
  pointerWithin,
  type CollisionDetection,
} from "@dnd-kit/core";

/**
 * Pointer drags resolve from the pointer the operator is aiming with. Keyboard
 * drags have no pointer coordinates, so they retain dnd-kit's geometric
 * closest-corner navigation.
 *
 * Keeping an empty pointer result is intentional: a pointer released outside
 * every droppable must produce `over = null`, never snap to the nearest cell.
 */
export const pointerFirstCollision: CollisionDetection = (args) =>
  args.pointerCoordinates == null ? closestCorners(args) : pointerWithin(args);
