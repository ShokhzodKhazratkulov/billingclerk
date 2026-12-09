import type {
  DevicePushToken,
  ExpoPushTokenOptions,
  NotificationBehavior,
  NotificationPermissionsStatus,
} from 'expo-notifications';
import {
  conversationRoute,
  loadRoute,
  tripRoute,
  tripStopRoute,
} from '@/navigation/routes';

export const foregroundNotificationBehavior = Object.freeze({
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
}) satisfies NotificationBehavior;

interface ProjectConstants {
  easConfig?: { projectId?: string | null } | null;
  expoConfig?: {
    extra?: {
      eas?: { projectId?: string | null } | null;
    };
  } | null;
}

export function resolvePushProjectId(
  constants: ProjectConstants
): string | null {
  return (
    constants.easConfig?.projectId ??
    constants.expoConfig?.extra?.eas?.projectId ??
    null
  );
}

/** Preserve the native token delivered by Expo's rotation listener. Calling
 * getDevicePushTokenAsync again from that listener retriggers the listener
 * and can loop indefinitely. */
export function expoPushTokenOptions(
  projectId: string,
  devicePushToken?: DevicePushToken
): ExpoPushTokenOptions {
  return devicePushToken ? { projectId, devicePushToken } : { projectId };
}

export type NotificationPermissionState =
  | 'enabled'
  | 'prompt'
  | 'settings'
  | 'unavailable';

/** Log only known codes: native/API error messages can contain tokens or
 * provider configuration. Never forward those messages into driver copy. */
export function notificationErrorCode(cause: unknown): string {
  const code =
    cause !== null && typeof cause === 'object' && 'code' in cause
      ? cause.code
      : undefined;
  switch (code) {
    case 'E_REGISTRATION_FAILED':
    case 'ERR_NOTIFICATIONS_NETWORK_ERROR':
    case 'ERR_NOTIFICATIONS_SERVER_ERROR':
    case 'ERR_NOTIFICATIONS_NO_EXPERIENCE_ID':
    case 'ERR_NOTIFICATIONS_NO_APPLICATION_ID':
      return code;
    default:
      return 'NOTIFICATION_REGISTRATION_FAILED';
  }
}

/** Expo's cross-platform `granted` flag does not cover provisional iOS
 * authorization, which is still deliverable and must receive a push token. */
export function allowsNotifications(
  permission: NotificationPermissionsStatus
): boolean {
  const iosStatus = permission.ios?.status;
  return (
    permission.granted ||
    iosStatus === 2 || // IosAuthorizationStatus.AUTHORIZED
    iosStatus === 3 || // IosAuthorizationStatus.PROVISIONAL
    iosStatus === 4 // IosAuthorizationStatus.EPHEMERAL
  );
}

export function resolveNotificationPermissionState({
  capabilityEnabled,
  isSupportedDevice,
  permission,
}: {
  capabilityEnabled: boolean;
  isSupportedDevice: boolean;
  permission: NotificationPermissionsStatus;
}): NotificationPermissionState {
  if (!capabilityEnabled || !isSupportedDevice) return 'unavailable';
  if (allowsNotifications(permission)) return 'enabled';
  return permission.canAskAgain ? 'prompt' : 'settings';
}

type NotificationDestination =
  | ReturnType<typeof conversationRoute>
  | ReturnType<typeof loadRoute>
  | ReturnType<typeof tripRoute>
  | ReturnType<typeof tripStopRoute>;

interface NotificationResponseShape {
  actionIdentifier: string;
  notification: {
    request: {
      identifier: string;
      content: { data?: Record<string, unknown> };
    };
  };
}

function responseShape(value: unknown): NotificationResponseShape | null {
  if (!value || typeof value !== 'object') return null;
  const response = value as Record<string, unknown>;
  if (typeof response.actionIdentifier !== 'string') return null;
  if (!response.notification || typeof response.notification !== 'object') {
    return null;
  }
  const notification = response.notification as Record<string, unknown>;
  if (!notification.request || typeof notification.request !== 'object') {
    return null;
  }
  const request = notification.request as Record<string, unknown>;
  if (
    typeof request.identifier !== 'string' ||
    request.identifier.trim().length === 0 ||
    !request.content ||
    typeof request.content !== 'object'
  ) {
    return null;
  }
  const rawData = (request.content as Record<string, unknown>).data;
  if (rawData !== undefined && (!rawData || typeof rawData !== 'object')) {
    return null;
  }
  return value as NotificationResponseShape;
}

function routeIdentifier(value: unknown): string | null {
  if (typeof value !== 'string' || value !== value.trim()) return null;
  return /^[a-zA-Z0-9_-]{1,160}$/.test(value) ? value : null;
}

export function notificationResponseDestination(
  value: unknown
): NotificationDestination | null {
  const response = responseShape(value);
  if (!response) return null;
  const data = response.notification.request.content.data ?? {};
  if (data.route === 'inbox') {
    const conversationId = routeIdentifier(data.conversationId);
    return conversationId ? conversationRoute(conversationId) : null;
  }
  if (data.route === 'load') {
    const loadId = routeIdentifier(data.loadId);
    return loadId ? loadRoute(loadId) : null;
  }
  if (data.route === 'trip') {
    const tripId = routeIdentifier(data.tripId);
    return tripId ? tripRoute(tripId) : null;
  }
  if (data.route === 'trip_stop') {
    const tripId = routeIdentifier(data.tripId);
    const stopId = routeIdentifier(data.stopId);
    return tripId && stopId ? tripStopRoute(tripId, stopId) : null;
  }
  return null;
}

/** One native response can appear through both the cold-start cache and the
 * live listener. This bounded consumer makes navigation exactly once. */
export function createNotificationResponseConsumer(
  navigate: (destination: NotificationDestination) => void
) {
  const handled = new Set<string>();
  return (value: unknown): 'handled' | 'duplicate' | 'malformed' => {
    const response = responseShape(value);
    if (!response) return 'malformed';
    const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
    if (handled.has(key)) return 'duplicate';
    handled.add(key);
    if (handled.size > 64) {
      const oldest = handled.values().next().value;
      if (oldest) handled.delete(oldest);
    }
    const destination = notificationResponseDestination(response);
    if (destination) navigate(destination);
    return 'handled';
  };
}
