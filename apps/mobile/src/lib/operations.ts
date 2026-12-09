import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  DriverLocationShare,
  MobileProfile,
  OperationsActivityEvent,
  OperationsConversation,
  OperationsException,
  OperationsMessage,
} from '@/domain/types';
import { appendDemoMessage, demoActivityEvents, demoConversations } from '@/domain/fixtures';
import { apiRequest } from '@/lib/api';
import { mobileDeviceMetadata, workflowRequestId } from '@/lib/device-identity';
import { mobileRuntimeModes } from '@/lib/runtime-modes';
import {
  driverAvailabilityResponseSchema,
  locationShareResponseSchema,
  locationSharesSchema,
  operationsExceptionResponseSchema,
  operationsExceptionsSchema,
  operationsActivitySchema,
  operationsExceptionUpdateResponseSchema,
  operationsInboxSchema,
} from '@/lib/schemas';
import type { DurableMessageSendResult } from '@/offline/operations-outbox';
import {
  operationsOutboxSummary,
  sendOperationsMessageDurably,
} from '@/offline/operations-outbox';

const operationsRoles = new Set(['owner', 'admin', 'dispatcher', 'driver']);
// Demo data is a development-only QA artifact — mirrors `app-provider.tsx`'s
// own module-scope `demoEnabled`.
const demoEnabled = mobileRuntimeModes.demoMode;

export function useOperations(profile: MobileProfile) {
  const queryClient = useQueryClient();
  // M-20/M-40: `demoProfile` now grants `messages.view` to driver/dispatcher
  // (see `domain/fixtures.ts`) so the capability gate below no longer blocks
  // the query — `!demoEnabled` is what keeps a demo session from firing a
  // LIVE network request for it (the M-41 pattern), while the fixture below
  // fills the same slot.
  const enabled =
    !demoEnabled &&
    profile.id !== 'signed-out' &&
    operationsRoles.has(profile.role) &&
    profile.capabilities.includes('messages.view');
  const inbox = useQuery({
    queryKey: ['mobile-operations-inbox', profile.id],
    queryFn: () =>
      apiRequest('/api/mobile/v1/operations/inbox', operationsInboxSchema),
    enabled,
    refetchInterval: enabled ? 15_000 : false,
  });
  // The demo inbox's local state: three fixture conversations, plus whatever
  // `sendMessage` appends locally in this session. Initialized once — the
  // whole `(tabs)` tree remounts on a role switch (`key={profile.role}` in
  // `(tabs)/_layout.tsx`), which resets this along with everything else.
  const [demoConversationList, setDemoConversationList] = useState<
    OperationsConversation[]
  >(() => (demoEnabled ? demoConversations() : []));
  const demoMessageSeq = useRef(0);
  const exceptions = useQuery({
    queryKey: ['mobile-operations-exceptions', profile.id],
    queryFn: () =>
      apiRequest(
        '/api/mobile/v1/operations/exceptions',
        operationsExceptionsSchema
      ),
    enabled,
    refetchInterval: enabled ? 20_000 : false,
  });
  const locationShares = useQuery({
    queryKey: ['mobile-location-shares', profile.id],
    queryFn: () =>
      apiRequest('/api/mobile/v1/operations/location', locationSharesSchema),
    enabled:
      profile.id !== 'signed-out' &&
      profile.capabilities.includes('location.view'),
    refetchInterval: profile.role === 'driver' ? 30_000 : 15_000,
  });
  const outbox = useQuery({
    queryKey: [
      'mobile-operations-outbox',
      profile.organizationId,
      profile.id,
    ],
    queryFn: () =>
      operationsOutboxSummary({
        userId: profile.id,
        orgId: profile.organizationId,
      }),
    enabled: profile.id !== 'signed-out',
  });

  const invalidateOperations = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['mobile-operations-inbox'] }),
      queryClient.invalidateQueries({
        queryKey: ['mobile-operations-exceptions'],
      }),
      queryClient.invalidateQueries({ queryKey: ['mobile-location-shares'] }),
      queryClient.invalidateQueries({ queryKey: ['mobile-loads'] }),
      queryClient.invalidateQueries({ queryKey: ['mobile-drivers'] }),
      queryClient.invalidateQueries({ queryKey: ['mobile-bootstrap'] }),
    ]);
  };
  const sendMessageMutation = useMutation({
    mutationFn: async ({
      body,
      driverId,
      loadId,
    }: {
      body: string;
      driverId?: string;
      loadId?: string;
    }) => {
      const device = await mobileDeviceMetadata();
      return sendOperationsMessageDurably(
        { userId: profile.id, orgId: profile.organizationId },
        {
          requestId: workflowRequestId(device.id),
          body,
          ...(driverId ? { driverId } : {}),
          ...(loadId ? { loadId } : {}),
        }
      );
    },
    onSuccess: async () => {
      await invalidateOperations();
      await queryClient.invalidateQueries({
        queryKey: ['mobile-operations-outbox'],
      });
    },
  });
  const availabilityMutation = useMutation({
    mutationFn: ({
      driverId,
      note,
      status,
    }: {
      driverId?: string;
      note?: string | null;
      status: 'Available' | 'OnLoad' | 'OffDuty';
    }) =>
      apiRequest(
        '/api/mobile/v1/operations/availability',
        driverAvailabilityResponseSchema,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(driverId ? { driverId } : {}),
            status,
            note: note ?? null,
          }),
        }
      ),
    onSuccess: invalidateOperations,
  });
  const exceptionMutation = useMutation({
    mutationFn: async ({
      category,
      loadId,
      severity,
      summary,
    }: {
      category: string;
      loadId: string;
      severity: 'Low' | 'Medium' | 'High' | 'Critical';
      summary: string;
    }) => {
      const device = await mobileDeviceMetadata();
      return apiRequest(
        '/api/mobile/v1/operations/exceptions',
        operationsExceptionResponseSchema,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId: workflowRequestId(device.id),
            category,
            loadId,
            severity,
            summary,
          }),
        }
      );
    },
    onSuccess: invalidateOperations,
  });
  const exceptionUpdateMutation = useMutation({
    mutationFn: (
      input:
        | { action: 'acknowledge' | 'resolve'; exceptionId: string }
        // A waiver releases one vehicle from the evidence gate, so the reason is
        // part of the command — the server records who authorized it and why.
        | { action: 'waive'; exceptionId: string; reason: string }
        // The way back, for a car that turns up after it was released.
        | { action: 'restore'; exceptionId: string; reason: string }
    ) =>
      apiRequest(
        '/api/mobile/v1/operations/exceptions',
        operationsExceptionUpdateResponseSchema,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: invalidateOperations,
  });
  const locationMutation = useMutation({
    mutationFn: (input:
      | { command: 'start' | 'stop'; loadId: string }
      | {
          command: 'checkin';
          loadId: string;
          lat: number;
          lng: number;
          accuracy: number | null;
        }) =>
      apiRequest(
        '/api/mobile/v1/operations/location',
        locationShareResponseSchema,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        }
      ),
    onSuccess: invalidateOperations,
  });

  const demoSendMessage = async ({
    body,
    driverId,
    loadId,
  }: {
    body: string;
    driverId?: string;
    loadId?: string;
  }): Promise<DurableMessageSendResult> => {
    demoMessageSeq.current += 1;
    const message: OperationsMessage = {
      id: `demo-message-${demoMessageSeq.current}`,
      authorUserId: profile.id,
      authorDriverId: profile.driverId,
      authorRole: profile.role,
      authorName: profile.name,
      body,
      createdAt: new Date().toISOString(),
    };
    setDemoConversationList((current) =>
      appendDemoMessage(current, message, { driverId, loadId })
    );
    // Never `queued: true` — demo mode has no outbox to defer to, so the
    // conversation-screen's "Saved for delivery, will send when connectivity
    // returns" alert (which only fires on `queued`) would be a lie in demo.
    return {
      queued: false,
      conversationId: loadId ?? driverId ?? message.id,
      messageId: message.id,
      targetDriverId: driverId ?? profile.driverId ?? 'driver-001',
      replayed: false,
    };
  };

  return {
    conversations: demoEnabled
      ? demoConversationList
      : ((inbox.data?.conversations ?? []) as OperationsConversation[]),
    exceptions: demoEnabled
      ? []
      : ((exceptions.data?.exceptions ?? []) as OperationsException[]),
    locationShares: (locationShares.data?.shares ?? []) as DriverLocationShare[],
    error: demoEnabled ? null : (inbox.error ?? exceptions.error ?? locationShares.error),
    // M-20: a disabled react-query stays `isPending: true` forever — that IS
    // the "Loading conversations" that never settled. Demo has no query to
    // wait on, so it is never loading.
    isLoading: demoEnabled ? false : inbox.isPending || exceptions.isPending,
    isPending:
      sendMessageMutation.isPending ||
      availabilityMutation.isPending ||
      exceptionMutation.isPending ||
      exceptionUpdateMutation.isPending ||
      locationMutation.isPending,
    outbox: outbox.data ?? { pending: 0, blocked: 0 },
    refresh: async () => {
      if (demoEnabled) return;
      await Promise.all([
        inbox.refetch(),
        exceptions.refetch(),
        locationShares.refetch(),
      ]);
    },
    sendMessage: demoEnabled ? demoSendMessage : sendMessageMutation.mutateAsync,
    setAvailability: availabilityMutation.mutateAsync,
    reportException: exceptionMutation.mutateAsync,
    updateException: exceptionUpdateMutation.mutateAsync,
    applyLocationCommand: locationMutation.mutateAsync,
  };
}

export function useLoadOperationsActivity(
  profile: MobileProfile,
  loadId: string
) {
  const enabled =
    !demoEnabled &&
    profile.id !== 'signed-out' &&
    operationsRoles.has(profile.role) &&
    loadId.length > 0;
  const query = useQuery({
    queryKey: ['mobile-operations-activity', profile.id, loadId],
    queryFn: () =>
      apiRequest(
        `/api/mobile/v1/operations/activity?loadId=${encodeURIComponent(loadId)}`,
        operationsActivitySchema
      ),
    enabled,
    refetchInterval: enabled ? 15_000 : false,
  });
  // M-20/M-40: load detail's ACTIVITY section rendered an amber transport
  // error for a demo-empty list (M-10). Three fixture rows so it has an
  // honest history in demo instead of a fabricated "History unavailable".
  return {
    events: demoEnabled
      ? demoActivityEvents(loadId)
      : ((query.data?.events ?? []) as OperationsActivityEvent[]),
    error: demoEnabled ? null : query.error,
    isLoading: demoEnabled ? false : query.isPending,
    refresh: query.refetch,
  };
}
