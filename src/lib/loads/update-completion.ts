import "server-only";

import { scheduleLoadLaneResolution } from "@/lib/geocode-load-schedule";
import { scheduleNewLoadAssignmentNotification } from "@/lib/mobile/load-assignment-server";

interface CommittedLoad {
  id: string;
  driverId: string | null;
  loadNumber: string | null;
  vehicleInfo: string | null;
  origin: string;
  destination: string;
  pickupDate: Date | null;
}

/** Register best-effort work only after the governed load transaction commits. */
export function scheduleLoadUpdateCompletion(input: {
  orgId: string;
  previousDriverId: string | null;
  load: CommittedLoad;
  laneChanged: boolean;
}): void {
  scheduleNewLoadAssignmentNotification({
    orgId: input.orgId,
    previousDriverId: input.previousDriverId,
    load: input.load,
  });
  if (input.laneChanged) {
    scheduleLoadLaneResolution(input.orgId, input.load.id);
  }
}
