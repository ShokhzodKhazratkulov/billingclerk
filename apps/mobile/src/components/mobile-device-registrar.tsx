import { useEffect } from 'react';
import * as Notifications from 'expo-notifications';
import { useRouter } from 'expo-router';
import { AppState } from 'react-native';
import {
  createNotificationResponseConsumer,
  foregroundNotificationBehavior,
  notificationErrorCode,
} from '@/lib/notification-config';
import { registerCurrentNotificationState } from '@/lib/notification-registration';
import { useApp } from '@/providers/app-provider';

Notifications.setNotificationHandler({
  handleNotification: async () => foregroundNotificationBehavior,
});

export function MobileDeviceRegistrar() {
  const router = useRouter();
  const { isDemo, needsAuth, profile } = useApp();

  useEffect(() => {
    if (isDemo || needsAuth || profile.id === 'signed-out' || !profile.organizationId) return;
    const actor = { userId: profile.id, orgId: profile.organizationId };
    let cancelled = false;
    const register = async (devicePushToken?: Notifications.DevicePushToken) => {
      if (cancelled) return;
      await registerCurrentNotificationState(devicePushToken, actor);
    };
    void register().catch((cause: unknown) => {
      console.warn('[mobile-device] registration failed', notificationErrorCode(cause));
    });
    const pushTokenSubscription = Notifications.addPushTokenListener((devicePushToken) => {
      void register(devicePushToken).catch((cause: unknown) => {
        console.warn('[mobile-device] push token refresh failed', notificationErrorCode(cause));
      });
    });
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void register().catch((cause: unknown) => {
        console.warn('[mobile-device] foreground registration failed', notificationErrorCode(cause));
      });
    });
    return () => {
      cancelled = true;
      pushTokenSubscription.remove();
      appStateSubscription.remove();
    };
  }, [isDemo, needsAuth, profile.id, profile.organizationId]);

  useEffect(() => {
    const consume = createNotificationResponseConsumer((destination) => {
      router.push(destination);
    });
    const handleResponse = (response: unknown) => {
      consume(response);
      try {
        Notifications.clearLastNotificationResponse();
      } catch (cause) {
        console.warn('[mobile-device] notification response clear failed', notificationErrorCode(cause));
      }
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(
      handleResponse
    );
    try {
      const coldStartResponse = Notifications.getLastNotificationResponse();
      if (coldStartResponse) handleResponse(coldStartResponse);
    } catch (cause) {
      console.warn('[mobile-device] cold-start notification read failed', notificationErrorCode(cause));
    }
    return () => subscription.remove();
  }, [router]);

  return null;
}
