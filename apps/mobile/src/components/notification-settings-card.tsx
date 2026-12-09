import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import * as Linking from 'expo-linking';
import { AppState, Platform, StyleSheet, Text, View } from 'react-native';
import {
  FieldPressable,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  type MobilePalette,
} from '@/design';
import { sameActor, type ActorScope } from '@/lib/actor-scope';
import { notificationErrorCode } from '@/lib/notification-config';
import {
  refreshNotificationRegistration,
  notificationRegistrationSnapshot,
  subscribeNotificationRegistration,
  type NotificationRegistrationState,
  type NotificationRegistrationViewState,
} from '@/lib/notification-registration';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';

const isAndroid = Platform.OS === 'android';

const COPY: Record<
  NotificationRegistrationState,
  { title: string; detail: string; action: string | null }
> = {
  enabled: {
    title: 'Dispatch alerts on',
    detail: `Load changes and operations messages can reach this ${platformDeviceName}.`,
    action: 'Manage',
  },
  prompt: {
    title: 'Dispatch alerts',
    detail: 'Load changes and dispatch messages.',
    action: 'Enable',
  },
  settings: {
    title: 'Notifications off',
    detail: `Open ${platformDeviceName} Settings to restore load and operations alerts.`,
    action: 'Open Settings',
  },
  retry: {
    title: 'Dispatch alerts need attention',
    detail: 'We couldn’t connect alerts on this device. Try again to check the connection.',
    action: 'Retry',
  },
  'restart-required': {
    title: 'Restart Haulspan for alerts',
    detail: 'Close Haulspan fully, then reopen it. If alerts still won’t connect, contact support.',
    action: null,
  },
  'support-required': {
    title: 'Dispatch alerts couldn’t connect',
    detail: 'Sign in again. If alerts still won’t connect, contact support.',
    action: null,
  },
  unavailable: {
    title: 'Notifications unavailable',
    detail: isAndroid
      ? 'Push alerts require the Android app with Google Play services.'
      : `Push alerts require the signed ${platformDeviceName} app on a physical device.`,
    action: null,
  },
};

export function NotificationSettingsCard({
  palette,
}: {
  palette: MobilePalette;
}) {
  const { isDemo, needsAuth, profile } = useApp();
  const registrationScope = useMemo(() =>
    !isDemo && !needsAuth && profile.id !== 'signed-out' && profile.organizationId
      ? { userId: profile.id, orgId: profile.organizationId }
      : null,
  [isDemo, needsAuth, profile.id, profile.organizationId]);
  const registrationState = useSyncExternalStore<NotificationRegistrationViewState>(subscribeNotificationRegistration,
    useCallback(() => notificationRegistrationSnapshot(registrationScope), [registrationScope]), () => 'checking');
  const [settingsError, setSettingsError] = useState<ActorScope | null>(null);
  const viewState = sameActor(settingsError, registrationScope) ? 'retry' : registrationState;
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const actionPending = useRef(false);

  const refresh = useCallback(async (requestPermission = false) => {
    if (registrationScope) await refreshNotificationRegistration(requestPermission, registrationScope);
  }, [registrationScope]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || actionPending.current) return;
      setSettingsError(null);
      void refresh();
    });
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, [refresh]);

  const handleAction = async () => {
    if (actionPending.current || viewState === 'checking' || viewState === 'unavailable') return;
    actionPending.current = true;
    setSettingsError(null);
    setBusy(true);
    try {
      if (viewState === 'prompt' || viewState === 'retry') {
        await refresh(viewState === 'prompt');
      } else {
        await Linking.openSettings();
      }
    } catch (cause: unknown) {
      console.warn('[notifications] settings open failed', notificationErrorCode(cause));
      if (mounted.current) setSettingsError(registrationScope);
    } finally {
      actionPending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const copy = registrationScope === null
    ? {
        title: 'Dispatch alerts',
        detail: 'Sign in to your account to connect dispatch alerts.',
        action: null,
      }
    : viewState === 'checking' ? null : COPY[viewState];
  const enabled = viewState === 'enabled';
  // The row's own dot carries the status; the trailing text carries the
  // action. No icon-in-tinted-tile — flat row, hairline-free (it is the only
  // row in its section).
  const dotColor = enabled
    ? palette.info
    : viewState === 'unavailable'
      ? palette.faint
      : palette.warning;

  return (
    <FieldPressable
      accessibilityHint={
        copy?.action
          ? viewState === 'prompt'
            ? 'Shows the notification permission request'
            : viewState === 'retry'
              ? 'Retries connecting dispatch alerts on this device'
              : 'Opens this app’s notification settings'
          : undefined
      }
      accessibilityLabel={copy ? `${copy.title}. ${copy.detail}` : 'Checking notification status'}
      accessibilityRole={copy?.action ? 'button' : undefined}
      accessibilityState={copy?.action ? { disabled: busy } : undefined}
      disabled={!copy?.action || busy}
      onPress={copy?.action ? () => void handleAction() : undefined}
      pressedColor={copy?.action ? palette.surfaceMuted : undefined}
      style={styles.row}>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <View style={styles.copy}>
        <Text
          accessibilityLiveRegion="polite"
          maxFontSizeMultiplier={1.6}
          style={[styles.title, { color: palette.ink }]}>
          {copy?.title ?? 'Checking notification status'}
        </Text>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.detail, { color: palette.muted }]}>
          {copy?.detail ?? `Checking the alert connection on this ${platformDeviceName}.`}
        </Text>
      </View>
      {copy?.action ? (
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.action, { color: busy ? palette.faint : palette.action }]}>
          {busy ? 'Working…' : copy.action}
        </Text>
      ) : null}
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: mobileLayout.minimumTouchTarget + mobileSpacing[4],
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
    paddingVertical: mobileSpacing[3],
  },
  dot: { width: 8, height: 8, borderRadius: mobileRadius.pill },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...mobileTypography.cardTitle },
  detail: { ...mobileTypography.meta },
  action: { ...mobileTypography.label },
});
