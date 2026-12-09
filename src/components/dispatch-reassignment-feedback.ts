"use client";

import { toast } from "@/components/kit/toast";
import type { Load } from "@/lib/hooks/load-types";
import { dispatchReassignmentBlockReason } from "@/lib/dispatch-week-signals";

/** Show the server-mirrored reason before an optimistic driver change. */
export function allowDispatchReassignment(
  load: Load | undefined,
  wireDriverId: string
): boolean {
  if (!load) return true;
  const reason = dispatchReassignmentBlockReason(
    load,
    wireDriverId === "" ? null : wireDriverId
  );
  if (!reason) return true;
  toast.error(reason);
  return false;
}
