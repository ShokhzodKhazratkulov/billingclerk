import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import {
  FieldPressable,
  InstrumentLabel,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import {
  onboardMovements,
  tripCapacity,
  tripNextAction,
  tripStopProgress,
} from '@/domain/trip-work';
import { effectiveTripWork, projectTripExecution } from '@/offline/trip-outbox-contract';
import { useOfflineSync } from '@/providers/offline-sync-provider';

export function TripTodayInstrument({
  onPress,
  trip,
}: {
  onPress: () => void;
  trip: MobileTripWorkTrip;
}) {
  const palette = useMobilePalette();
  const { tripIntents } = useOfflineSync();
  const sourceTrip = trip;
  const intents = tripIntents[sourceTrip.id] ?? [];
  const effectiveTrip = effectiveTripWork(sourceTrip, intents);
  const projection = projectTripExecution(sourceTrip, intents);
  const progress = tripStopProgress(effectiveTrip);
  const capacity = tripCapacity(effectiveTrip);
  const onboardCount = onboardMovements(effectiveTrip).length;
  const nextAction = tripNextAction(effectiveTrip);
  const stop = progress.current ?? progress.next;

  return (
    <FieldPressable
      accessibilityHint="Opens this Trip"
      accessibilityLabel={`${effectiveTrip.tripNumber}. ${effectiveTrip.status}. ${nextAction.label}`}
      accessibilityRole="button"
      onPress={onPress}
      restColor={palette.routeInstrument}
      style={styles.card}>
      <View style={styles.topRow}>
        <View style={styles.copy}>
          <InstrumentLabel tone="route">CURRENT TRIP</InstrumentLabel>
          <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: palette.routeInstrumentInk }]}>
            {effectiveTrip.name ?? effectiveTrip.tripNumber}
          </Text>
          {effectiveTrip.name ? (
            <Text maxFontSizeMultiplier={1.8} style={[styles.tripNumber, { color: palette.routeInstrumentMuted }]}>
              {effectiveTrip.tripNumber}
            </Text>
          ) : null}
        </View>
        <View style={[styles.open, { backgroundColor: palette.routeInstrumentAction }]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.openText, { color: palette.onRouteInstrumentAction }]}>Open</Text>
          <SymbolView
            name="chevron.right"
            size={12}
            tintColor={palette.onRouteInstrumentAction}
          />
        </View>
      </View>

      <View style={[styles.stopBand, { borderColor: palette.instrumentLine }]}>
        <Text maxFontSizeMultiplier={1.7} style={[styles.stopLabel, { color: palette.routeInstrumentMuted }]}>
          {progress.current ? 'AT STOP' : 'NEXT STOP'}
        </Text>
        <Text maxFontSizeMultiplier={1.8} style={[styles.stopName, { color: palette.routeInstrumentInk }]}>
          {stop ? `${stop.sequence}. ${stop.name}` : 'No remaining stop'}
        </Text>
        <Text maxFontSizeMultiplier={1.8} style={[styles.action, { color: palette.routeInstrumentAction }]}>
          {projection.pendingCount > 0
            ? `${nextAction.label} · ${projection.pendingCount} saved`
            : nextAction.label}
        </Text>
      </View>

      <View style={styles.facts}>
        <TripFact
          label="Status"
          muted={palette.routeInstrumentMuted}
          value={effectiveTrip.status === 'InProgress' ? 'In progress' : effectiveTrip.status}
          valueColor={palette.routeInstrumentInk}
        />
        <TripFact
          label="Onboard"
          muted={palette.routeInstrumentMuted}
          value={`${onboardCount}`}
          valueColor={palette.routeInstrumentInk}
        />
        <TripFact
          label="Capacity"
          muted={palette.routeInstrumentMuted}
          value={
            capacity.nominalUnits === null
              ? `${capacity.usedUnits} used`
              : `${capacity.usedUnits}/${capacity.nominalUnits}`
          }
          valueColor={palette.routeInstrumentInk}
        />
      </View>
    </FieldPressable>
  );
}

function TripFact({
  label,
  muted,
  value,
  valueColor,
}: {
  label: string;
  muted: string;
  value: string;
  valueColor: string;
}) {
  return (
    <View style={styles.fact}>
      <Text maxFontSizeMultiplier={1.8} style={[styles.factValue, { color: valueColor }]}>{value}</Text>
      <Text maxFontSizeMultiplier={2} style={[styles.factLabel, { color: muted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderCurve: 'continuous',
    borderRadius: mobileRadius.card,
    gap: 16,
    overflow: 'hidden',
    padding: 18,
  },
  topRow: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  copy: { flex: 1, gap: 3, minWidth: 0 },
  title: { ...mobileTypography.titleLarge },
  tripNumber: { ...mobileTypography.meta },
  open: {
    alignItems: 'center',
    borderCurve: 'continuous',
    borderRadius: mobileRadius.control,
    flexDirection: 'row',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: 13,
  },
  openText: { ...mobileTypography.label },
  stopBand: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 4,
    paddingVertical: 13,
  },
  stopLabel: { ...mobileTypography.overline },
  stopName: { ...mobileTypography.cardTitle },
  action: { ...mobileTypography.meta },
  facts: { flexDirection: 'row', gap: 16 },
  fact: { flex: 1, gap: 3, minWidth: 0 },
  factValue: { ...mobileTypography.bodyStrong, fontVariant: ['tabular-nums'] },
  factLabel: { ...mobileTypography.micro },
});
