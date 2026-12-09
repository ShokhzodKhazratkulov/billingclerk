import { PtiWorkGateAction } from '@/pti/pti-work-gate-action';
import { useState } from 'react';
import { Alert, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { useRouter } from 'expo-router';
import type { MobileTripWorkStop } from '@billingclerk/shared/mobile/trip-work-contract';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldAction,
  FieldAlert,
  FieldPressable,
  FieldScreen,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { formatDate, readableStatus } from '@/domain/format';
import { tripOverviewAction } from '@/domain/trip-execution-ui';
import {
  movementVehicleLabel,
  onboardMovements,
  orderedTripStops,
  tripCapacity,
  tripStopProgress,
} from '@/domain/trip-work';
import { TripRouteMap } from '@/maps/trip-route-map';
import { platformDeviceName } from '@/lib/platform-copy';
import { ptiHistoryRoute, tripStopRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { useTripRouteGeometry } from '@/providers/use-trip-route-geometry';
import {
  effectiveTripWork,
  tripIntentMayBeReviewed,
  projectTripExecution,
} from '@/offline/trip-outbox-contract';
import { PtiTodayCard } from './pti-today-card';

export function TripOverviewScreen({ tripId }: { tripId: string }) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const { getTrip, profile } = useApp();
  const {
    queueTripExecution,
    reviewTripExecution,
    retryTripNow,
    tripIntents,
  } = useOfflineSync();
  const sourceTrip = getTrip(tripId);
  const routeGeometry = useTripRouteGeometry(
    sourceTrip &&
      profile.role === 'driver' &&
      profile.id.length > 0 &&
      profile.organizationId.length > 0
      ? {
          userId: profile.id,
          orgId: profile.organizationId,
          tripId: sourceTrip.id,
          tripVersion: sourceTrip.version,
        }
      : null
  );
  const intents = tripIntents[tripId] ?? [];
  const trip = sourceTrip ? effectiveTripWork(sourceTrip, intents) : null;
  const projection = sourceTrip ? projectTripExecution(sourceTrip, intents) : null;
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;

  if (!trip) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail="This Trip is not in your current work snapshot. Ask dispatch to verify the assignment."
          title="Trip unavailable"
          tone="danger"
        />
      </FieldScreen>
    );
  }

  const stops = orderedTripStops(trip);
  const progress = tripStopProgress(trip);
  const currentStop = progress.current;
  const nextStop = progress.next;
  const action = tripOverviewAction(trip);
  const attention = projection?.attention ?? null;
  const attentionReviewable = attention
    ? tripIntentMayBeReviewed(attention)
    : false;
  const onboard = onboardMovements(trip);
  const capacity = tripCapacity(trip);

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <View style={styles.heroCopy}>
            {/* The native header already shows the trip number (§16) — this
                title only renders when there is a real friendly name to add. */}
            {trip.name ? (
              <>
                <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: palette.ink }]}>
                  {trip.name}
                </Text>
                <Text maxFontSizeMultiplier={1.8} style={[styles.subtitle, { color: palette.muted }]}>
                  {trip.tripNumber}
                </Text>
              </>
            ) : null}
          </View>
          <StatusIndicator
            label={readableStatus(trip.status)}
            tone={trip.status === 'AllDelivered' ? 'success' : 'info'}
          />
        </View>
        <Text maxFontSizeMultiplier={1.9} style={[styles.schedule, { color: palette.muted }]}>
          {formatDate(trip.plannedStartAt)} → {formatDate(trip.plannedEndAt)}
        </Text>
      </View>

      <TripRouteMap route={routeGeometry.data?.data ?? null} stops={stops} />

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail={`${stops.length} stops`}
          title="Route now"
        />
        <View style={[styles.nowCard, { backgroundColor: palette.routeInstrument }]}>
          <StopNowRow
            label="Current"
            onPress={
              currentStop
                ? () => router.push(tripStopRoute(trip.id, currentStop.id))
                : null
            }
            stop={currentStop}
          />
          <View style={[styles.nowDivider, { backgroundColor: palette.instrumentLine }]} />
          <StopNowRow
            label="Next"
            onPress={
              nextStop
                ? () => router.push(tripStopRoute(trip.id, nextStop.id))
                : null
            }
            stop={nextStop}
          />
          <FieldAction
            disabled={
              working ||
              projection?.attention !== null ||
              action.kind === 'disabled'
            }
            haptic="confirmation"
            label={working ? `Saving on this ${platformDeviceName}…` : action.label}
            onPress={() => {
              if (!sourceTrip || action.kind === 'disabled') return;
              if (action.kind === 'open_stop') {
                router.push(tripStopRoute(trip.id, action.stopId));
                return;
              }
              setWorking(true);
              setActionError(null);
              void queueTripExecution({
                tripId: trip.id,
                stopId: action.stopId,
                command: action.command,
                snapshotVersion: sourceTrip.version,
                captureLocation: action.captureLocation,
              })
                .catch((cause: unknown) =>
                  setActionError(
                    cause instanceof Error
                      ? cause.message
                      : 'The Trip action could not be saved.'
                  )
                )
                .finally(() => setWorking(false));
            }}
            tone="instrument"
          />
          {/* Only speaks when there is something to report: a queued action
              (what's saved) or a disabled primary (why it's disabled). No
              always-on reassurance line when neither is true. */}
          {projection && projection.pendingCount > 0 ? (
            <Text
              maxFontSizeMultiplier={1.9}
              style={[styles.readOnly, { color: palette.routeInstrumentMuted }]}>
              {`${projection.pendingCount} Trip action${projection.pendingCount === 1 ? '' : 's'} saved on this ${platformDeviceName} and sending automatically.`}
            </Text>
          ) : action.kind === 'disabled' ? (
            <Text
              maxFontSizeMultiplier={1.9}
              style={[styles.readOnly, { color: palette.routeInstrumentMuted }]}>
              {action.reason}
            </Text>
          ) : null}
        </View>
      </View>

      {actionError ? (
        <FieldAlert detail={actionError} title="Trip action not saved" tone="danger" />
      ) : null}
      <PtiWorkGateAction reason={attention?.reason} detail={attention?.detail} />
      {attention ? (
        <FieldAlert
          detail={
            attention.error ??
            'The office refused a queued Trip action. Retry after resolving the stop requirement.'
          }
          title="Trip action needs attention"
          tone="danger"
        />
      ) : null}
      {attentionReviewable ? (
        <ActionRow
          isLast
          onPress={() => {
            if (working || !attention) return;
            setWorking(true);
            setActionError(null);
            void reviewTripExecution(attention.id)
              .then((result) => Alert.alert('Trip updated', result.message))
              .catch((cause: unknown) =>
                setActionError(
                  cause instanceof Error
                    ? cause.message
                    : 'The updated Trip could not be reviewed.'
                )
              )
              .finally(() => setWorking(false));
          }}
          title={working ? 'Reviewing updated Trip…' : 'Review updated Trip'}
          trailing="none"
        />
      ) : attention?.status === 'needs_attention' ? (
        <ActionRow
          isLast
          onPress={() => void retryTripNow(trip.id)}
          title="Retry Trip actions"
          trailing="none"
        />
      ) : null}

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Stop order" />
        <View style={[styles.rail, { backgroundColor: palette.surface }]}>
          {stops.map((stop, index) => (
            <StopRailRow
              isLast={index === stops.length - 1}
              key={stop.id}
              onPress={() => router.push(tripStopRoute(trip.id, stop.id))}
              stop={stop}
            />
          ))}
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Onboard" />
        <View style={[styles.surfaceCard, { backgroundColor: palette.surface }]}>
          <View style={styles.capacityRow}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.capacityValue, { color: palette.ink }]}>
              {capacity.nominalUnits === null
                ? `${capacity.usedUnits} units onboard`
                : `${capacity.usedUnits} / ${capacity.nominalUnits} units`}
            </Text>
            <Text maxFontSizeMultiplier={1.9} style={[styles.capacityMeta, { color: palette.muted }]}>
              {capacity.nominalUnits === null
                ? 'Trailer capacity is not configured.'
                : capacity.usedUnits > capacity.nominalUnits
                  ? `${capacity.usedUnits - capacity.nominalUnits} over capacity`
                  : `${capacity.nominalUnits - capacity.usedUnits} available`}
            </Text>
          </View>
          {onboard.length > 0 ? (
            onboard.map((movement) => (
              <View key={movement.id} style={styles.vehicleRow}>
                <SymbolView name="car.fill" size={17} tintColor={palette.muted} />
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.vehicleText, { color: palette.ink }]}>
                  {movementVehicleLabel(movement)}
                </Text>
                <Text maxFontSizeMultiplier={1.9} style={[styles.vehicleMeta, { color: palette.muted }]}>
                  {movement.capacityUnits} unit{movement.capacityUnits === 1 ? '' : 's'}
                </Text>
              </View>
            ))
          ) : (
            <Text maxFontSizeMultiplier={1.8} style={[styles.empty, { color: palette.muted }]}>
              No vehicles onboard.
            </Text>
          )}
        </View>
      </View>

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Rig" />
        <View style={[styles.surfaceCard, { backgroundColor: palette.surface }]}>
          <RigRow label="Truck" value={trip.truck?.unitNumber ?? 'Not assigned'} />
          <RigRow label="Trailer" value={trip.trailer?.unitNumber ?? 'Not assigned'} />
          <FieldPressable
            accessibilityRole="button"
            onPress={() => router.push(ptiHistoryRoute())}
            restColor={palette.surfaceMuted}
            style={styles.historyButton}>
            <Text maxFontSizeMultiplier={1.8} style={[styles.historyText, { color: palette.ink }]}>
              PTI history
            </Text>
            <SymbolView name="chevron.right" size={13} tintColor={palette.muted} />
          </FieldPressable>
        </View>
        <PtiTodayCard />
      </View>
    </FieldScreen>
  );
}

function StopNowRow({
  label,
  onPress,
  stop,
}: {
  label: string;
  onPress: (() => void) | null;
  stop: MobileTripWorkStop | null;
}) {
  const palette = useMobilePalette();
  const body = (
    <>
      <View style={styles.nowCopy}>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[styles.nowLabel, { color: palette.routeInstrumentMuted }]}>
          {label.toUpperCase()}
        </Text>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[styles.nowName, { color: palette.routeInstrumentInk }]}>
          {stop ? `${stop.sequence}. ${stop.name}` : 'None'}
        </Text>
        {stop?.address ? (
          <Text
            maxFontSizeMultiplier={1.9}
            style={[styles.nowAddress, { color: palette.routeInstrumentMuted }]}>
            {stop.address}
          </Text>
        ) : null}
      </View>
      {onPress ? (
        <SymbolView name="chevron.right" size={14} tintColor={palette.routeInstrumentAction} />
      ) : null}
    </>
  );
  return onPress ? (
    <FieldPressable accessibilityRole="button" onPress={onPress} style={styles.nowRow}>
      {body}
    </FieldPressable>
  ) : (
    <View style={styles.nowRow}>{body}</View>
  );
}

function StopRailRow({
  isLast,
  onPress,
  stop,
}: {
  isLast: boolean;
  onPress: () => void;
  stop: MobileTripWorkStop;
}) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityLabel={`Stop ${stop.sequence}. ${stop.name}. ${readableStatus(stop.status)}`}
      accessibilityRole="button"
      onPress={onPress}
      style={[
        styles.railRow,
        !isLast && { borderBottomColor: palette.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={[styles.sequence, { borderColor: palette.line }]}>
        {/* A fixed 32x32 circle — scaling the digit at large accessibility
            text sizes would overflow the badge rather than help legibility. */}
        <Text allowFontScaling={false} style={[styles.sequenceText, { color: palette.ink }]}>
          {stop.sequence}
        </Text>
      </View>
      <View style={styles.railCopy}>
        <Text maxFontSizeMultiplier={1.8} style={[styles.railName, { color: palette.ink }]}>
          {stop.name}
        </Text>
        <Text maxFontSizeMultiplier={1.9} style={[styles.railMeta, { color: palette.muted }]}>
          {readableStatus(stop.status)}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={13} tintColor={palette.faint} />
    </FieldPressable>
  );
}

function RigRow({ label, value }: { label: string; value: string }) {
  const palette = useMobilePalette();
  return (
    <View style={styles.rigRow}>
      <Text maxFontSizeMultiplier={1.9} style={[styles.rigLabel, { color: palette.muted }]}>
        {label}
      </Text>
      <Text maxFontSizeMultiplier={1.8} style={[styles.rigValue, { color: palette.ink }]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 16,
  },
  hero: { gap: 7 },
  heroTop: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  heroCopy: { flex: 1, gap: 3, minWidth: 0 },
  title: { ...mobileTypography.screenTitle },
  subtitle: { ...mobileTypography.meta },
  schedule: { ...mobileTypography.body },
  section: { gap: 12 },
  nowCard: {
    borderCurve: 'continuous',
    borderRadius: mobileRadius.card,
    gap: 12,
    padding: 17,
  },
  nowRow: { alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 56 },
  nowCopy: { flex: 1, gap: 3, minWidth: 0 },
  nowLabel: { ...mobileTypography.overline },
  nowName: { ...mobileTypography.cardTitle },
  nowAddress: { ...mobileTypography.meta },
  nowDivider: { height: StyleSheet.hairlineWidth },
  readOnly: { ...mobileTypography.meta, textAlign: 'center' },
  rail: { borderCurve: 'continuous', borderRadius: mobileRadius.card, overflow: 'hidden' },
  railRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 11,
    minHeight: 68,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  sequence: {
    alignItems: 'center',
    borderRadius: mobileRadius.pill,
    borderWidth: 1.5,
    height: 32,
    justifyContent: 'center',
    width: 32,
  },
  sequenceText: { ...mobileTypography.label, fontVariant: ['tabular-nums'] },
  railCopy: { flex: 1, gap: 3, minWidth: 0 },
  railName: { ...mobileTypography.bodyStrong },
  railMeta: { ...mobileTypography.meta },
  surfaceCard: {
    borderCurve: 'continuous',
    borderRadius: mobileRadius.card,
    gap: 12,
    padding: 16,
  },
  capacityRow: { gap: 3 },
  capacityValue: { ...mobileTypography.cardTitle, fontVariant: ['tabular-nums'] },
  capacityMeta: { ...mobileTypography.meta },
  vehicleRow: { alignItems: 'center', flexDirection: 'row', gap: 9, minHeight: 34 },
  vehicleText: { ...mobileTypography.body, flex: 1 },
  vehicleMeta: { ...mobileTypography.meta },
  empty: { ...mobileTypography.body },
  rigRow: { alignItems: 'center', flexDirection: 'row', gap: 12 },
  rigLabel: { ...mobileTypography.meta, flex: 1 },
  rigValue: { ...mobileTypography.bodyStrong },
  historyButton: {
    alignItems: 'center',
    borderCurve: 'continuous',
    borderRadius: mobileRadius.control,
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingHorizontal: 14,
  },
  historyText: { ...mobileTypography.label },
});
