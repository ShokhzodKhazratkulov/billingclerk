import * as Location from 'expo-location';
import type { DriverWorkflowCommand } from '@/domain/types';
import { apiRequest } from './api';
import { mobileDeviceMetadata, workflowRequestId } from './device-identity';
import { workflowCommandResponseSchema } from './schemas';

export interface WorkflowCommandOptions {
  /** Frozen at enqueue. Null preserves a request captured by an older app. */
  workflowCapability?: "driver-workflow-v2" | null;
  vin?: string;
  vehicleId?: string;
  captureLocation?: boolean;
  requestId?: string;
  /**
   * A fix taken EARLIER, when the driver was standing at the stop.
   *
   * Wins over `captureLocation`, and that precedence is the whole point. Asking
   * iOS for a fix here was correct only while sending was synchronous with the
   * tap. Now that an arrival is enqueued durably and may not go on the wire
   * until the phone finds signal two hours and forty miles later, a fix taken at
   * SEND time would put a coordinate on an arrival record that describes
   * somewhere the driver has already left — a fabricated signal (C-31). The
   * outbox captures at enqueue and hands the result down here.
   */
  location?: { lat: number; lng: number; accuracy: number | null } | null;
}

export async function captureWorkflowLocation() {
  return currentLocation();
}

async function currentLocation() {
  try {
    const currentPermission = await Location.getForegroundPermissionsAsync();
    const permission = currentPermission.granted
      ? currentPermission
      : await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) return undefined;
    const fix =
      (await Location.getLastKnownPositionAsync()) ??
      (await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      }));
    return {
      lat: fix.coords.latitude,
      lng: fix.coords.longitude,
      accuracy: fix.coords.accuracy,
    };
  } catch {
    return undefined;
  }
}

export async function sendWorkflowCommand(
  loadId: string,
  command: DriverWorkflowCommand,
  options: WorkflowCommandOptions = {}
) {
  const device = await mobileDeviceMetadata();
  const location =
    options.location ??
    (options.captureLocation ? await currentLocation() : undefined) ??
    undefined;
  return apiRequest(
    `/api/mobile/v1/loads/${encodeURIComponent(loadId)}/workflow`,
    workflowCommandResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command,
        ...(options.workflowCapability === null ? {} : { workflowCapability: "driver-workflow-v2" }),
        requestId: options.requestId ?? workflowRequestId(device.id),
        device,
        ...(options.vin ? { vin: options.vin } : {}),
        ...(options.vehicleId ? { vehicleId: options.vehicleId } : {}),
        ...(location ? { location } : {}),
      }),
    }
  );
}
