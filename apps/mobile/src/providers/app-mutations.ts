import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '@/lib/api';
import { mobileDeviceMetadata, workflowRequestId } from '@/lib/device-identity';
import { invalidationLifecycleHook } from './app-mutations-contract';
import {
  driverStatusResponseSchema,
  loadAssignmentResponseSchema,
  loadDelayResponseSchema,
  operationsExceptionResponseSchema,
  phoneCheckinResponseSchema,
} from '@/lib/schemas';
import {
  sendWorkflowCommand,
  type WorkflowCommandOptions,
} from '@/lib/workflow';
import type { DriverWorkflowCommand } from '@/domain/types';

/**
 * Every write the app makes, and the query keys each one invalidates.
 *
 * Split out of `app-provider.tsx` when that file crossed this repository's
 * ~600 line limit. Grouping the mutations also puts the cache-coherence rule in
 * one readable place: a write that changes what a load looks like invalidates
 * `mobile-loads`, so no screen is left drawing the state before it.
 *
 * WHICH LIFECYCLE HOOK invalidates each mutation below is decided by
 * `app-mutations-contract.ts`, not here — see that module for the full
 * per-mutation rationale (F7: an errored workflow command may still have
 * committed server-side, so `onSuccess`-only leaves the client dead-looping
 * on stale cache; other mutations are audited there too).
 */
export function useAppMutations() {
  const queryClient = useQueryClient();
  const invalidateLoads = () =>
    queryClient.invalidateQueries({ queryKey: ['mobile-loads'] });
  const workflowMutation = useMutation({
    mutationFn: ({
      command,
      loadId,
      options,
    }: {
      command: DriverWorkflowCommand;
      loadId: string;
      options?: WorkflowCommandOptions;
    }) => sendWorkflowCommand(loadId, command, options),
    ...invalidationLifecycleHook('workflowMutation', invalidateLoads),
  });
  const assignmentMutation = useMutation({
    mutationFn: ({
      driverId,
      loadId,
    }: {
      driverId: string | null;
      loadId: string;
    }) =>
      apiRequest('/api/loads', loadAssignmentResponseSchema, {
        body: JSON.stringify({ id: loadId, driverId: driverId ?? '' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    ...invalidationLifecycleHook('assignmentMutation', invalidateLoads),
  });
  const delayMutation = useMutation({
    mutationFn: ({
      loadId,
      reason,
    }: {
      loadId: string;
      reason: string | null;
    }) =>
      apiRequest('/api/tma/delay', loadDelayResponseSchema, {
        body: JSON.stringify({ loadId, reason }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PATCH',
      }),
    ...invalidationLifecycleHook('delayMutation', invalidateLoads),
  });
  const vehicleExceptionMutation = useMutation({
    mutationFn: async ({
      loadId,
      summary,
      vehicleId,
    }: {
      loadId: string;
      summary: string;
      vehicleId: string;
    }) => {
      const device = await mobileDeviceMetadata();
      return apiRequest(
        '/api/mobile/v1/operations/exceptions',
        operationsExceptionResponseSchema,
        {
          body: JSON.stringify({
            code: 'VehicleMissing',
            loadId,
            requestId: workflowRequestId(device.id),
            summary,
            vehicleId,
          }),
          headers: { 'Content-Type': 'application/json' },
          method: 'POST',
        }
      );
    },
    // The report changes what the load detail must draw for that vehicle, so
    // the loads query is the key that has to go stale.
    ...invalidationLifecycleHook('vehicleExceptionMutation', invalidateLoads),
  });
  const checkinMutation = useMutation({
    mutationFn: ({ loadId, note }: { loadId: string; note: string | null }) =>
      apiRequest('/api/loads/checkins', phoneCheckinResponseSchema, {
        body: JSON.stringify({ loadId, note }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }),
  });
  const driverStatusMutation = useMutation({
    mutationFn: ({
      driverId,
      status,
    }: {
      driverId: string;
      status: 'Active' | 'Inactive';
    }) =>
      apiRequest('/api/drivers', driverStatusResponseSchema, {
        body: JSON.stringify({ id: driverId, status }),
        headers: { 'Content-Type': 'application/json' },
        method: 'PUT',
      }),
    ...invalidationLifecycleHook('driverStatusMutation', () =>
      queryClient.invalidateQueries({ queryKey: ['mobile-drivers'] })
    ),
  });

  return {
    assignmentMutation,
    checkinMutation,
    delayMutation,
    driverStatusMutation,
    vehicleExceptionMutation,
    workflowMutation,
  };
}
