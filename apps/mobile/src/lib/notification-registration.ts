import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { currentActorScope, sameActor, type ActorScope } from '@/lib/actor-scope';
import { ApiRequestError } from '@/lib/api-error';
import { isTransportFailure } from '@/offline/transport-failures';
import { withDeadline } from '@/lib/request-deadline';
import {
  expoPushTokenOptions,
  notificationErrorCode,
  resolveNotificationPermissionState,
  resolvePushProjectId,
  type NotificationPermissionState,
} from '@/lib/notification-config';
import {
  beginMobileDeviceRegistration,
  isCurrentMobileDeviceRegistration,
  registerMobileInstallation,
  subscribeMobileDeviceRegistration,
  type MobileRegistrationLease,
} from '@/lib/mobile-device-client';

export type NotificationRegistrationState = NotificationPermissionState | 'retry' |
  'restart-required' | 'support-required';
export type NotificationRegistrationViewState = NotificationRegistrationState | 'checking';

const stateListeners = new Set<() => void>();
let observedState: { lease: MobileRegistrationLease; state: NotificationRegistrationViewState } | null = null;

export function subscribeNotificationRegistration(listener: () => void): () => void {
  stateListeners.add(listener);
  const unsubscribeDevice = subscribeMobileDeviceRegistration(listener);
  return () => { stateListeners.delete(listener); unsubscribeDevice(); };
}

/** A previously enabled result stops describing the installation as soon as
 * suspension, another registration, or a different actor retires its lease. */
export function notificationRegistrationSnapshot(actor: ActorScope | null): NotificationRegistrationViewState {
  if (!actor) return 'unavailable';
  return observedState && sameActor(observedState.lease.actor, actor) &&
    isCurrentMobileDeviceRegistration(observedState.lease) ? observedState.state : 'checking';
}

function publishRegistrationState(lease: MobileRegistrationLease, state: NotificationRegistrationViewState): void {
  if (!isCurrentMobileDeviceRegistration(lease)) return;
  observedState = { lease, state };
  for (const listener of stateListeners) listener();
}

let nativeTokenNeedsRestart = false;
const TOKEN_REQUEST_DEADLINE_MS = 20_000;
let latestRegistration: {
  lease: MobileRegistrationLease;
  result: Promise<NotificationRegistrationState>;
} | null = null;

/** Android 13+ needs a channel before requesting notification permission.
 * Match the expo-notifications defaultChannel in the native app config. */
async function prepareNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('dispatch', {
    name: 'Dispatch alerts',
    importance: Notifications.AndroidImportance.HIGH,
  });
}

/** One settings refresh owns permission, token and server state. Returning a
 * retry state keeps the recovery in the row and never claims permission alone
 * proves this installation is registered. */
export function refreshNotificationRegistration(
  requestPermission = false,
  actor: ActorScope | null = currentActorScope()
): Promise<NotificationRegistrationState> {
  return startRegistration(actor, requestPermission);
}

/** Register the installation without ever prompting. A null token is still
 * sent so the server can clear a token after permission is removed. Failures
 * propagate without clearing a previously registered token. An enabled result
 * means both token acquisition and the installation PUT succeeded. */
export function registerCurrentNotificationState(
  devicePushToken?: Notifications.DevicePushToken,
  actor: ActorScope | null = currentActorScope(),
  stillCurrent?: () => boolean
): Promise<NotificationRegistrationState> {
  return startRegistration(actor, false, devicePushToken, stillCurrent);
}

function startRegistration(
  actor: ActorScope | null,
  requestPermission: boolean,
  devicePushToken?: Notifications.DevicePushToken,
  stillCurrent?: () => boolean
): Promise<NotificationRegistrationState> {
  const lease = beginMobileDeviceRegistration(actor, stillCurrent);
  if (!lease) return Promise.resolve('unavailable');
  publishRegistrationState(lease, 'checking');
  const result = performRegistration(lease, requestPermission, devicePushToken).then((state) => {
    publishRegistrationState(lease, state);
    return state;
  });
  latestRegistration = { lease, result };
  return result;
}

/** A superseded settings request follows the newer result for the same actor.
 * It never blesses a later sign-in/account using the old request's UI. */
function newerRegistrationState(lease: MobileRegistrationLease): Promise<NotificationRegistrationState> {
  const latest = latestRegistration;
  if (latest && latest.lease.sequence > lease.sequence &&
    latest.lease.generation === lease.generation &&
    sameActor(latest.lease.actor, lease.actor) &&
    sameActor(lease.actor, currentActorScope())) return latest.result;
  return Promise.resolve('unavailable');
}

async function performRegistration(
  lease: MobileRegistrationLease,
  requestPermission: boolean,
  devicePushToken?: Notifications.DevicePushToken
): Promise<NotificationRegistrationState> {
  let expoPushToken: string | null = null;
  let state: NotificationPermissionState = 'unavailable';
  let stage: 'native' | 'token' | 'installation' = 'native';
  try {
    const enabled = Constants.expoConfig?.extra?.enablePushNotifications === true;
    // Google Play Android emulators support FCM. The native SDK reports missing
    // services through the same recovery path as an unsupported physical phone.
    const isSupportedDevice = Device.isDevice || Platform.OS === 'android';
    if (enabled && isSupportedDevice) {
      await prepareNotificationChannel();
      if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
      if (requestPermission) {
        await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowBadge: false, allowSound: true },
        });
      }
      if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
      const permission = await Notifications.getPermissionsAsync();
      if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
      state = resolveNotificationPermissionState({ capabilityEnabled: enabled, isSupportedDevice, permission });
      if (state === 'enabled') {
        const projectId = resolvePushProjectId(Constants);
        if (!projectId) return 'support-required';
        // This Expo SDK retains a rejected native-token promise. Retry cannot
        // recreate it; only a fresh app process can.
        if (nativeTokenNeedsRestart) return 'restart-required';
        stage = 'token';
        // Only token acquisition runs behind this deadline. The losing SDK
        // promise has no continuation that can register a late token.
        const token = await withDeadline(
          TOKEN_REQUEST_DEADLINE_MS,
          () => Object.assign(new Error('Notification token request timed out.'), {
            code: 'ERR_NOTIFICATIONS_NETWORK_ERROR',
          }),
          () => Notifications.getExpoPushTokenAsync(expoPushTokenOptions(projectId, devicePushToken))
        );
        if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
        expoPushToken = token.data;
        stage = 'native';
        // Permission can change while token acquisition is pending, even when
        // no foreground listener managed to start a newer registration yet.
        const currentPermission = await Notifications.getPermissionsAsync();
        if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
        state = resolveNotificationPermissionState({ capabilityEnabled: enabled, isSupportedDevice, permission: currentPermission });
        if (state !== 'enabled') expoPushToken = null;
      }
    }
    stage = 'installation';
    const registered = await registerMobileInstallation(expoPushToken, lease);
    return registered ? state : newerRegistrationState(lease);
  } catch (cause: unknown) {
    const code = notificationErrorCode(cause);
    // Latch even a superseded native failure: Expo's cached promise is shared
    // by every actor and caller in this process.
    if (stage === 'token' && code === 'E_REGISTRATION_FAILED') nativeTokenNeedsRestart = true;
    if (!isCurrentMobileDeviceRegistration(lease)) return newerRegistrationState(lease);
    console.warn('[notifications] registration failed', code);
    if (stage === 'token') {
      return code === 'ERR_NOTIFICATIONS_NETWORK_ERROR' || code === 'ERR_NOTIFICATIONS_SERVER_ERROR'
        ? 'retry' : 'restart-required';
    }
    if (stage === 'installation') {
      return isTransportFailure(cause) ||
        (cause instanceof ApiRequestError && (cause.status === 429 || cause.status >= 500))
        ? 'retry' : 'support-required';
    }
    return 'restart-required';
  }
}
