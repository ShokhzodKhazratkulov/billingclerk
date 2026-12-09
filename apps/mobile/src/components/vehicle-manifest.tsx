import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldPressable,
  StatusIndicator,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type { InspectionPhase, MobileLoad, MobileVehicle } from '@/domain/types';
import { vehicleAccountability } from '@/domain/vehicle-progress';
import { platformDeviceName } from '@/lib/platform-copy';

/**
 * Which cars on this load are accounted for, and what to do about the ones that
 * are not.
 *
 * The server refuses to advance a multi-vehicle load until every assigned
 * vehicle has evidence. That refusal used to arrive as one red alert naming no
 * car and offering nothing — the driver could not even tell which vehicle was
 * outstanding. This is the other half of that guard: the manifest says which,
 * and each outstanding row carries both real exits — inspect it, or report that
 * it is not here so dispatch can release the load.
 */
export function VehicleManifest({
  load,
  locallyReported,
  onInspect,
  onReportMissing,
  phase,
}: {
  load: MobileLoad;
  /**
   * Cars this phone has reported missing that the office has not received.
   *
   * INJECTED, so this component keeps no path into the durable store, and
   * DISTINCT from a server-side report: a driver who believes dispatch has been
   * told stops looking for the car and waits for a waiver nobody can grant.
   */
  locallyReported: ReadonlySet<string>;
  onInspect: (vehicle: MobileVehicle) => void;
  onReportMissing: (vehicle: MobileVehicle) => void;
  phase: InspectionPhase;
}) {
  const palette = useMobilePalette();
  // At the largest text sizes an identity and two 44pt actions cannot share a
  // line. The repository's standing rule is to stack rather than clip, using the
  // same `ACCESSIBILITY_LAYOUT_SCALE` breakpoint every other operational surface uses.
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  if (load.vehicles.length < 2) return null;

  return (
    <View
      accessibilityLabel={`${load.vehicles.length} vehicles on this load`}
      style={[styles.manifest, { backgroundColor: palette.surface }]}>
      <Text
        maxFontSizeMultiplier={1.6}
        style={[styles.eyebrow, { color: palette.faint }]}>
        {phase === 'Pickup' ? 'VEHICLES TO PICK UP' : 'VEHICLES TO DELIVER'}
      </Text>
      {load.vehicles.map((vehicle, index) => {
        const accountability = vehicleAccountability(
          load,
          vehicle,
          phase,
          locallyReported,
          platformDeviceName
        );
        const name = vehicle.vehicleInfo ?? `Vehicle ${index + 1}`;
        const identity = vehicle.vinLast6 ? `${name} · …${vehicle.vinLast6}` : name;

        return (
          <View
            key={vehicle.id}
            style={[
              styles.row,
              accessibilityLayout && styles.rowAccessibility,
              { borderColor: palette.line },
            ]}>
            <View style={styles.identity}>
              <Text
                maxFontSizeMultiplier={1.8}
                style={[styles.name, { color: palette.ink }]}>
                {identity}
              </Text>
              {/* The scan line above stays short so nine rows stay scannable;
                  the full VIN gets its own line because the driver matches it
                  against a gate pass and a bill of lading, and selectable so it
                  can be copied rather than retyped. */}
              {vehicle.rawVin ? (
                <Text
                  accessibilityLabel={`VIN ${vehicle.rawVin.split('').join(' ')}`}
                  maxFontSizeMultiplier={1.7}
                  selectable
                  style={[styles.note, { color: palette.muted }]}>
                  {vehicle.rawVin}
                </Text>
              ) : null}
              {accountability.state === 'reported' ||
              accountability.state === 'reportedLocally' ? (
                <Text
                  maxFontSizeMultiplier={1.9}
                  style={[styles.note, { color: palette.muted }]}>
                  {accountability.summary} · dispatch has to release this load
                  before it can be completed
                </Text>
              ) : null}
              {accountability.state === 'waived' ? (
                <Text
                  maxFontSizeMultiplier={1.9}
                  style={[styles.note, { color: palette.muted }]}>
                  {accountability.reason ?? 'Dispatch released this vehicle.'}
                </Text>
              ) : null}
            </View>

            <View
              style={[
                styles.trailing,
                accessibilityLayout && styles.trailingAccessibility,
              ]}>
              {/* ADJUDICATED 2026-08-17: dot by default; the two genuinely
                  exceptional states (a car reported missing) keep the
                  compact filled pill — the SuperDispatch INOP idiom — every
                  other state (ready/waived/awaiting) is a neutral dot. */}
              <StatusIndicator
                appearance={
                  statusTone(accountability.state) === 'warning' ? 'pill' : 'dot'
                }
                label={statusLabel(accountability.state)}
                tone={statusTone(accountability.state)}
              />
              {accountability.state === 'awaiting' ? (
                <View style={styles.actions}>
                  <ManifestAction
                    label="Inspect"
                    onPress={() => onInspect(vehicle)}
                    tint={palette.action}
                  />
                  <ManifestAction
                    label="Not here"
                    onPress={() => onReportMissing(vehicle)}
                    tint={palette.warning}
                  />
                </View>
              ) : null}
              {/* A released car that turns up still gets inspected. The release
                  only stops the load WAITING on it — it never makes evidence
                  unwelcome, and without this the state was terminal in both
                  directions: no route to an inspection, and no way to undo. */}
              {accountability.state === 'waived' ? (
                <View style={styles.actions}>
                  <ManifestAction
                    label="Inspect anyway"
                    onPress={() => onInspect(vehicle)}
                    tint={palette.action}
                  />
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function ManifestAction({
  label,
  onPress,
  tint,
}: {
  label: string;
  onPress: () => void;
  tint: string;
}) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={onPress}
      restColor={palette.surfaceMuted}
      style={styles.action}>
      <Text maxFontSizeMultiplier={1.6} style={[styles.actionText, { color: tint }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

function statusLabel(state: string): string {
  switch (state) {
    case 'ready':
      return 'Evidence ready';
    case 'reported':
      return 'Reported missing';
    // Whose word it is, in the app's existing durable vocabulary. "Reported
    // missing" here would claim the office knows.
    case 'reportedLocally':
      return `Reported — on this ${platformDeviceName}`;
    case 'waived':
      return 'Released by dispatch';
    default:
      return 'Needs evidence';
  }
}

function statusTone(state: string): 'success' | 'warning' | 'info' | 'neutral' {
  switch (state) {
    case 'ready':
      return 'success';
    case 'reported':
    case 'reportedLocally':
      return 'warning';
    case 'waived':
      return 'neutral';
    default:
      return 'info';
  }
}

const styles = StyleSheet.create({
  manifest: {
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    padding: 16,
    gap: 12,
  },
  eyebrow: { ...mobileTypography.overline },
  // Divider INSIDE the grouped list — stays (rule 5).
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
  },
  rowAccessibility: { flexDirection: 'column', alignItems: 'stretch' },
  identity: { flex: 1, gap: 4 },
  name: { ...mobileTypography.bodyStrong },
  note: { ...mobileTypography.meta },
  trailing: { alignItems: 'flex-end', gap: 8 },
  trailingAccessibility: { alignItems: 'stretch' },
  actions: { flexDirection: 'row', gap: 8 },
  // Filled, borderless chip (rule 5) — the tint lives in the label text.
  action: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
  },
  actionText: { ...mobileTypography.bodyStrong },
});
