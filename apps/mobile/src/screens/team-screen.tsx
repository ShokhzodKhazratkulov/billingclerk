import { memo, useCallback, useMemo } from 'react';
import {
  Alert,
  Linking,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SymbolView } from '@/components/symbol-view';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAlert,
  FieldPressable,
  ScreenIdentityHeader,
  StatusIndicator,
  mobileLayout,
  mobileTypography,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import { EmptyState } from '@/design/empty-state';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import type {
  DriverLocationShare,
  MobileDriver,
  MobileLoad,
} from '@/domain/types';
import { useOperations } from '@/lib/operations';
import { mapCoordinateUrl, mapUnavailableMessage } from '@/lib/map-links';
import { useApp } from '@/providers/app-provider';
import { teamRowMeta, teamRowStatus, type TeamRowActiveLoad } from './team-row-contract';

type DriverRowModel = MobileDriver & {
  activeLoadCount: number;
  activeVehicleCount: number;
  activeLoad: TeamRowActiveLoad | null;
  delayedLoadCount: number;
  location: {
    lat: number;
    lng: number;
    createdAt: string;
  } | null;
};

export function TeamScreen() {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const {
    drivers,
    driversLoading,
    driversUnavailable,
    error,
    loads,
    operationsPending,
    profile,
    refresh,
    setDriverStatus,
  } = useApp();
  const {
    isPending: availabilityPending,
    locationShares,
    setAvailability,
  } = useOperations(profile);

  const roster = useMemo(
    () =>
      drivers.map((driver) => driverRow(driver, loads, locationShares)),
    [drivers, loads, locationShares]
  );

  const toggleDriver = useCallback(
    (driver: DriverRowModel) => {
      void triggerFieldHaptic('selection');
      if (driver.status !== 'Inactive') {
        const update = (
          status: 'Available' | 'OnLoad' | 'OffDuty'
        ) => {
          void setAvailability({ driverId: driver.id, status }).catch(
            (cause: unknown) => {
              Alert.alert(
                'Availability unchanged',
                cause instanceof Error ? cause.message : 'The update failed.'
              );
            }
          );
        };
        Alert.alert(
          `${driver.name} · availability`,
          'Employment status remains active. This controls the live dispatch roster.',
          [
            { style: 'cancel', text: 'Cancel' },
            { onPress: () => update('Available'), text: 'Available' },
            { onPress: () => update('OnLoad'), text: 'On load' },
            { onPress: () => update('OffDuty'), text: 'Off duty' },
          ]
        );
        return;
      }
      Alert.alert(
        'Return to active roster',
        `${driver.name} will become eligible for operations availability updates.`,
        [
          { style: 'cancel', text: 'Cancel' },
          {
            onPress: () => {
              void setDriverStatus(driver.id, 'Active').catch((cause: unknown) => {
                Alert.alert(
                  'Driver status unchanged',
                  cause instanceof Error ? cause.message : 'The update failed.'
                );
              });
            },
            text: 'Activate',
          },
        ]
      );
    },
    [setAvailability, setDriverStatus]
  );

  const renderDriver = useCallback(
    ({ item }: { item: DriverRowModel }) => (
      <DriverRosterRow
        accessibilityLayout={accessibilityLayout}
        disabled={operationsPending || availabilityPending}
        driver={item}
        onLocation={(driver) => {
          if (!driver.location) return;
          const { lat, lng } = driver.location;
          void Linking.openURL(mapCoordinateUrl(lat, lng)).catch(() => {
            Alert.alert('Map unavailable', mapUnavailableMessage('check-in'));
          });
        }}
        onToggle={toggleDriver}
      />
    ),
    [accessibilityLayout, availabilityPending, operationsPending, toggleDriver]
  );

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <FlashList
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        data={roster}
        keyboardShouldPersistTaps="handled"
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: palette.line }]} />
        )}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          driversLoading || driversUnavailable ? (
            <View style={styles.empty}>
              <Text maxFontSizeMultiplier={2} style={[styles.emptyText, { color: palette.muted }]}>
                {driversLoading ? 'Loading roster…' : 'Roster unavailable. Pull to retry.'}
              </Text>
            </View>
          ) : (
            <View style={styles.emptyState}>
              <EmptyState title="No drivers yet" />
            </View>
          )
        }
        ListHeaderComponent={
          <View style={styles.header}>
            <ScreenIdentityHeader
              accessibilityLayout={accessibilityLayout}
              alignTop
              eyebrow={profile.organizationName}
              subtitle={drivers.length === 1 ? '1 driver' : `${drivers.length} drivers`}
              title={ROLE_TAB_LABELS[profile.role]?.team ?? 'Team'}
            />
            {error ? (
              <FieldAlert
                detail="The last available roster is shown. Pull to retry."
                title="Live roster unavailable"
              />
            ) : null}
          </View>
        }
        onRefresh={refresh}
        refreshing={false}
        renderItem={renderDriver}
      />
    </View>
  );
}

const DriverRosterRow = memo(function DriverRosterRow({
  accessibilityLayout,
  disabled,
  driver,
  onToggle,
  onLocation,
}: {
  accessibilityLayout: boolean;
  disabled: boolean;
  driver: DriverRowModel;
  onLocation: (driver: DriverRowModel) => void;
  onToggle: (driver: DriverRowModel) => void;
}) {
  const palette = useMobilePalette();
  const inactive = driver.status === 'Inactive';
  const status = teamRowStatus(driver);
  const meta = teamRowMeta(driver);

  return (
    <FieldPressable
      accessibilityHint={
        inactive
          ? `Returns ${driver.name} to the active roster`
          : `Opens availability options for ${driver.name}`
      }
      accessibilityLabel={`${driver.name}. ${meta}`}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => onToggle(driver)}
      pressedColor={palette.surfaceMuted}
      style={[styles.driverRow, accessibilityLayout && styles.driverRowAccessibility]}>
      <View style={styles.driverCopy}>
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={1}
          style={[styles.driverName, { color: palette.ink }]}>
          {driver.name}
        </Text>
        <Text
          maxFontSizeMultiplier={1.9}
          numberOfLines={1}
          style={[styles.driverMeta, { color: palette.muted }]}>
          {meta}
        </Text>
      </View>
      <View style={styles.rowEnd}>
        {driver.location ? (
          <FieldPressable
            accessibilityLabel={`Open latest location for ${driver.name}`}
            accessibilityRole="button"
            disabled={disabled}
            hitSlop={8}
            onPress={() => onLocation(driver)}
            pressedColor={palette.surfaceMuted}
            style={styles.locationAction}>
            <SymbolView
              name="location.fill"
              tintColor={disabled ? palette.faint : palette.info}
              size={15}
            />
          </FieldPressable>
        ) : null}
        <StatusIndicator label={status.label} tone={status.tone} />
      </View>
    </FieldPressable>
  );
});

function driverRow(
  driver: MobileDriver,
  loads: MobileLoad[],
  locationShares: DriverLocationShare[]
): DriverRowModel {
  const active = loads.filter(
    (load) =>
      load.driver?.id === driver.id &&
      load.status !== 'Delivered' &&
      load.status !== 'Cancelled'
  );
  return {
    ...driver,
    activeLoadCount: active.length,
    activeVehicleCount: active.reduce(
      (total, load) => total + Math.max(1, load.vehicles.length),
      0
    ),
    activeLoad: active[0]
      ? { loadNumber: active[0].loadNumber, destination: active[0].destination }
      : null,
    delayedLoadCount: active.filter((load) => Boolean(load.delayReason)).length,
    location:
      locationShares
        .filter((share) => share.driverId === driver.id)
        .flatMap((share) => share.load.checkins)
        .filter(
          (
            checkin
          ): checkin is {
            lat: number;
            lng: number;
            accuracy: number | null;
            createdAt: string;
          } => checkin.lat !== null && checkin.lng !== null
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null,
  };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 14 + (Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 0),
    paddingBottom: mobileLayout.bottomClearance,
  },
  separator: { height: StyleSheet.hairlineWidth },
  header: { gap: 16, paddingBottom: 18 },
  driverRow: {
    minHeight: mobileLayout.minimumTouchTarget + 20,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  driverRowAccessibility: { alignItems: 'flex-start', flexWrap: 'wrap' },
  driverCopy: { flex: 1, minWidth: 0, gap: 3 },
  driverName: { flexShrink: 1, ...mobileTypography.bodyStrong },
  driverMeta: { ...mobileTypography.meta },
  rowEnd: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  locationAction: {
    width: mobileLayout.minimumTouchTarget,
    height: mobileLayout.minimumTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { paddingVertical: 52, alignItems: 'center' },
  emptyText: { ...mobileTypography.body, textAlign: 'center' },
  emptyState: { paddingTop: 6 },
});
