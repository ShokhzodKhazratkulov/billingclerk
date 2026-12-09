import { describe, expect, it } from 'vitest';
import type { NotificationPermissionsStatus } from 'expo-notifications';
import {
  allowsNotifications,
  createNotificationResponseConsumer,
  expoPushTokenOptions,
  foregroundNotificationBehavior,
  notificationErrorCode,
  notificationResponseDestination,
  resolveNotificationPermissionState,
  resolvePushProjectId,
} from './notification-config';

describe('push notification runtime configuration', () => {
  it('logs only known notification error codes, never SDK messages or arbitrary codes', () => {
    expect(notificationErrorCode({ code: 'E_REGISTRATION_FAILED', message: 'private details' })).toBe('E_REGISTRATION_FAILED');
    expect(notificationErrorCode({ code: 'ExpoPushToken[private]' })).toBe('NOTIFICATION_REGISTRATION_FAILED');
    expect(notificationErrorCode(new Error('private details'))).toBe('NOTIFICATION_REGISTRATION_FAILED');
    expect(notificationErrorCode(null)).toBe('NOTIFICATION_REGISTRATION_FAILED');
  });

  it('shows foreground notifications with sound without mutating the badge', () => {
    expect(foregroundNotificationBehavior).toEqual({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    });
  });

  it('prefers the EAS manifest project ID and falls back to embedded app config', () => {
    expect(
      resolvePushProjectId({
        easConfig: { projectId: 'eas-project' },
        expoConfig: { extra: { eas: { projectId: 'embedded-project' } } },
      })
    ).toBe('eas-project');
    expect(
      resolvePushProjectId({
        easConfig: null,
        expoConfig: { extra: { eas: { projectId: 'embedded-project' } } },
      })
    ).toBe('embedded-project');
    expect(resolvePushProjectId({ easConfig: null, expoConfig: null })).toBeNull();
  });

  it('reuses the native token supplied by the rotation listener', () => {
    const devicePushToken = { type: 'ios', data: 'rotated-apns-token' } as const;
    expect(expoPushTokenOptions('project-id', devicePushToken)).toEqual({
      projectId: 'project-id',
      devicePushToken,
    });
    expect(expoPushTokenOptions('project-id')).toEqual({
      projectId: 'project-id',
    });
  });

  it('distinguishes enabled, prompt, Settings recovery, and unavailable states', () => {
    const permission = (
      overrides: Record<string, unknown>
    ): NotificationPermissionsStatus =>
      ({
        status: 'undetermined',
        granted: false,
        canAskAgain: true,
        expires: 'never',
        ...overrides,
      }) as NotificationPermissionsStatus;
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: true,
        isSupportedDevice: true,
        permission: permission({ status: 'granted', granted: true }),
      })
    ).toBe('enabled');
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: true,
        isSupportedDevice: true,
        permission: permission({ ios: { status: 3 } }),
      })
    ).toBe('enabled');
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: true,
        isSupportedDevice: true,
        permission: permission({}),
      })
    ).toBe('prompt');
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: true,
        isSupportedDevice: true,
        permission: permission({ status: 'denied', canAskAgain: false }),
      })
    ).toBe('settings');
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: false,
        isSupportedDevice: true,
        permission: permission({ status: 'granted', granted: true }),
      })
    ).toBe('unavailable');
    expect(
      resolveNotificationPermissionState({
        capabilityEnabled: true,
        isSupportedDevice: false,
        permission: permission({ status: 'granted', granted: true }),
      })
    ).toBe('unavailable');
    expect(allowsNotifications(permission({ ios: { status: 4 } }))).toBe(true);
  });

  it('maps only valid inbox, load, Trip, and Trip-stop responses to native routes', () => {
    const response = (data: Record<string, unknown>, identifier = 'request-1') => ({
      actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
      notification: {
        request: { identifier, content: { data } },
      },
    });
    expect(
      notificationResponseDestination(
        response({ route: 'inbox', conversationId: 'conversation_1' })
      )
    ).toEqual({
      pathname: '/conversation/[id]',
      params: { id: 'conversation_1' },
    });
    expect(
      notificationResponseDestination(response({ route: 'load', loadId: 'load-1' }))
    ).toEqual({ pathname: '/loads/[id]', params: { id: 'load-1' } });
    expect(notificationResponseDestination(response({ route: 'load' }))).toBeNull();
    expect(
      notificationResponseDestination(response({ route: 'trip', tripId: 'trip-7' }))
    ).toEqual({ pathname: '/trips/[id]', params: { id: 'trip-7' } });
    expect(
      notificationResponseDestination(
        response({ route: 'trip_stop', tripId: 'trip-7', stopId: 'stop_2' })
      )
    ).toEqual({
      pathname: '/trips/[id]/stops/[stopId]',
      params: { id: 'trip-7', stopId: 'stop_2' },
    });
    expect(
      notificationResponseDestination(
        response({ route: 'trip_stop', tripId: 'trip-7' })
      )
    ).toBeNull();
    expect(
      notificationResponseDestination(
        response({ route: 'load', loadId: '../outside' })
      )
    ).toBeNull();
    expect(notificationResponseDestination({ notification: null })).toBeNull();
  });

  it('deduplicates one response delivered through cold-start and live channels', () => {
    const navigations: unknown[] = [];
    const consume = createNotificationResponseConsumer((destination) => {
      navigations.push(destination);
    });
    const response = {
      actionIdentifier: 'default',
      notification: {
        request: {
          identifier: 'same-request',
          content: { data: { route: 'load', loadId: 'load-1' } },
        },
      },
    };
    expect(consume(response)).toBe('handled');
    expect(consume(response)).toBe('duplicate');
    expect(consume({ nope: true })).toBe('malformed');
    expect(navigations).toEqual([
      { pathname: '/loads/[id]', params: { id: 'load-1' } },
    ]);
  });

  it('opens a Trip push exactly once across cold-start and live delivery', () => {
    const navigations: unknown[] = [];
    const consume = createNotificationResponseConsumer((destination) => {
      navigations.push(destination);
    });
    const response = {
      actionIdentifier: 'default',
      notification: {
        request: {
          identifier: 'trip-release-17',
          content: { data: { route: 'trip', tripId: 'trip-17', version: '4' } },
        },
      },
    };
    expect(consume(response)).toBe('handled');
    expect(consume(response)).toBe('duplicate');
    expect(navigations).toEqual([
      { pathname: '/trips/[id]', params: { id: 'trip-17' } },
    ]);
  });
});
