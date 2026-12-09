"use client";

/**
 * Per-driver color identity, dispatch UX pass. A small rounded chip carrying
 * the driver's 2-letter initials on their deterministic color (src/lib/
 * driver-colors.ts — same id always renders the same hue everywhere: week
 * board lanes, kanban lanes, the dispatch table's Driver column). Built on the
 * existing Avatar/AvatarFallback primitives (ui/avatar.tsx) rather than a new
 * visual language.
 *
 * Unassigned is NOT this component — it keeps its existing amber "Assign"
 * pill treatment (dispatch-inline.tsx) everywhere; a driver color for "no
 * driver" would be a lie (there's no id to hash).
 */
import * as React from "react";
import { Avatar, AvatarFallback } from "@/components/kit/avatar";
import { getDriverColor, getInitials } from "@/lib/driver-colors";
import { cn } from "@/lib/utils";

const SIZE_CLASS = {
  sm: "size-5 text-2xs",
  md: "size-7 text-xs",
} as const;

export function DriverAvatar({
  driverId,
  name,
  size = "sm",
  className,
}: {
  /** The hash seed — a driver's id, so color survives a name change. */
  driverId: string;
  name: string;
  size?: keyof typeof SIZE_CLASS;
  className?: string;
}) {
  const color = getDriverColor(driverId);
  const initials = getInitials(name);
  return (
    <Avatar
      className={cn(SIZE_CLASS[size], className)}
      aria-label={name}
    >
      <AvatarFallback className={cn(color.bg, color.fg, "font-semibold")}>
        {initials || "?"}
      </AvatarFallback>
    </Avatar>
  );
}
