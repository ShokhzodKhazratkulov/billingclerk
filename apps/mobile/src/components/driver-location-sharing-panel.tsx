import { Alert, StyleSheet, Text, View } from 'react-native';
import * as Location from 'expo-location';
import { SymbolView } from '@/components/symbol-view';
import {
  FieldPressable,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { MOBILE_PRODUCT_IDENTITY } from '@/brand/identity';
import { useOperations } from '@/lib/operations';
import { useApp } from '@/providers/app-provider';

export function DriverLocationSharingPanel({
  accessibilityLayout,
  loadId,
}: {
  accessibilityLayout: boolean;
  loadId: string;
}) {
  const palette = useMobilePalette();
  const { profile } = useApp();
  const { applyLocationCommand, isPending, locationShares } =
    useOperations(profile);
  if (profile.role !== 'driver') return null;

  const active = locationShares.find(
    (share) => share.loadId === loadId && share.status === 'Active'
  );

  const captureCheckin = async () => {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== 'granted') {
      throw new Error(
        'Location permission is required only while sharing is active.'
      );
    }
    const location = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced,
    });
    await applyLocationCommand({
      command: 'checkin',
      loadId,
      lat: location.coords.latitude,
      lng: location.coords.longitude,
      accuracy: location.coords.accuracy,
    });
  };

  const startSharing = () => {
    Alert.alert(
      'Share location for this load?',
      `${MOBILE_PRODUCT_IDENTITY.name} will send auditable check-ins only for this assigned load. You can stop at any time, and sharing closes when the load is closed.`,
      [
        { style: 'cancel', text: 'Not now' },
        {
          text: 'Start sharing',
          onPress: () => {
            void (async () => {
              try {
                const permission =
                  await Location.requestForegroundPermissionsAsync();
                if (permission.status !== 'granted') {
                  throw new Error('Location permission was not granted.');
                }
                await applyLocationCommand({ command: 'start', loadId });
                await captureCheckin();
              } catch (cause) {
                Alert.alert(
                  'Location sharing not started',
                  cause instanceof Error
                    ? cause.message
                    : 'The request could not be completed.'
                );
              }
            })();
          },
        },
      ]
    );
  };

  const stopSharing = () => {
    Alert.alert(
      'Stop sharing location?',
      'Dispatch will keep the check-in history, but no new location can be sent until you consent again.',
      [
        { style: 'cancel', text: 'Keep sharing' },
        {
          style: 'destructive',
          text: 'Stop sharing',
          onPress: () => {
            void applyLocationCommand({ command: 'stop', loadId }).catch(
              (cause: unknown) => {
                Alert.alert(
                  'Sharing still active',
                  cause instanceof Error
                    ? cause.message
                    : 'The request could not be completed.'
                );
              }
            );
          },
        },
      ]
    );
  };

  return (
    <View
      style={[
        styles.panel,
        accessibilityLayout && styles.panelAccessibility,
        { backgroundColor: active ? palette.infoSoft : palette.surface },
        // A default card on the canvas carries no hairline outline (rule 5);
        // the active state is a semantic callout, so it keeps an accent
        // border, matching the `FieldAlert` precedent.
        active && { borderWidth: 1, borderColor: palette.info },
      ]}>
      <View
        style={[
          styles.icon,
          { backgroundColor: active ? palette.info : palette.surfaceMuted },
        ]}>
        <SymbolView
          name={active ? 'location.fill' : 'location'}
          tintColor={active ? palette.canvas : palette.muted}
          size={19}
        />
      </View>
      <View style={styles.copy}>
        <Text style={[styles.title, { color: palette.ink }]}>
          {active ? 'Location sharing active' : 'Location sharing off'}
        </Text>
        <Text style={[styles.body, { color: palette.muted }]}>
          {active
            ? active.lastCheckinAt
              ? `Last check-in ${formatCheckin(active.lastCheckinAt)}`
              : 'Consent recorded · waiting for first check-in'
            : 'Consent-bound to this load and controlled by you'}
        </Text>
      </View>
      <View style={[styles.actions, accessibilityLayout && styles.actionsAccessibility]}>
        {active ? (
          <>
            <LocationAction
              disabled={isPending}
              label="Check in"
              onPress={() => {
                void captureCheckin().catch((cause: unknown) => {
                  Alert.alert(
                    'Check-in not sent',
                    cause instanceof Error
                      ? cause.message
                      : 'The request could not be completed.'
                  );
                });
              }}
            />
            <LocationAction
              disabled={isPending}
              label="Stop"
              onPress={stopSharing}
              warning
            />
          </>
        ) : (
          <LocationAction
            disabled={isPending}
            label="Start"
            onPress={startSharing}
          />
        )}
      </View>
    </View>
  );
}

function LocationAction({
  disabled,
  label,
  onPress,
  warning = false,
}: {
  disabled: boolean;
  label: string;
  onPress: () => void;
  warning?: boolean;
}) {
  const palette = useMobilePalette();
  // Real derived tones (rule 8), not an opacity ghost. The confirming action
  // takes the primary Electric Blue (rule 7); "Stop" is destructive, so it
  // stays quieter than the confirm — dangerInk on dangerSoft, no border
  // (rule 5) — never the loudest thing on the row.
  const fill = disabled
    ? palette.surfaceMuted
    : warning
      ? palette.dangerSoft
      : palette.action;
  const ink = disabled ? palette.faint : warning ? palette.dangerInk : palette.onAction;
  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      pressedColor={!disabled && !warning ? palette.actionPressed : undefined}
      restColor={fill}
      style={styles.action}>
      <Text maxFontSizeMultiplier={1.8} style={[styles.actionText, { color: ink }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

function formatCheckin(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  panelAccessibility: { alignItems: 'stretch', flexDirection: 'column' },
  icon: {
    width: 40,
    height: 40,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...mobileTypography.label },
  body: { ...mobileTypography.micro },
  actions: { alignItems: 'stretch', gap: 5 },
  actionsAccessibility: { width: '100%' },
  action: {
    minHeight: 44,
    minWidth: 66,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  actionText: { ...mobileTypography.micro },
});
