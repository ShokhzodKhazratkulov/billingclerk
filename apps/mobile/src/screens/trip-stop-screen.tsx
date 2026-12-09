import { PtiWorkGateAction } from '@/pti/pti-work-gate-action';
import { ExternalInspectionCard } from "@/external-inspection/external-inspection-card";
import { collectionReportMatchesStage } from "@billingclerk/shared/collection-method";
import { useState, type ComponentProps } from 'react';
import { Alert, Linking, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { useRouter, type Href } from 'expo-router';
import type { MobileTripWorkStop } from '@billingclerk/shared/mobile/trip-work-contract';
import { isFinalLoadDeliveryMovement } from '@billingclerk/shared/mobile/trip-cod-eligibility';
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
import { readableStatus } from '@/domain/format';
import {
  canDepartTripStop,
  type TripMovementAction,
} from '@/domain/trip-execution-ui';
import {
  tripStopWork,
  type TripStopTask,
} from '@/domain/trip-work';
import {
  inspectionRoute,
  tripCodReportRoute,
} from '@/navigation/routes';
import { mapDestinationUrl, mapUnavailableMessage } from '@/lib/map-links';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  effectiveTripWork,
  projectTripExecution,
  tripIntentMayBeReviewed,
} from '@/offline/trip-outbox-contract';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { TripStopTaskSection } from './trip-stop-task-section';

export function TripStopScreen({
  stopId,
  tripId,
}: {
  stopId: string;
  tripId: string;
}) {
  const palette = useMobilePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const { getTrip } = useApp();
  const {
    loadIntents,
    queueTripExecution,
    reviewTripExecution,
    retryTripNow,
    tripIntents,
  } = useOfflineSync();
  const sourceTrip = getTrip(tripId);
  const intents = tripIntents[tripId] ?? [];
  const trip = sourceTrip ? effectiveTripWork(sourceTrip, intents) : null;
  const projection = sourceTrip ? projectTripExecution(sourceTrip, intents) : null;
  const stop = trip?.stops.find((candidate) => candidate.id === stopId) ?? null;
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const [busyMovementId, setBusyMovementId] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!trip || !stop) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail="This stop is not in your current Trip snapshot. Ask dispatch to verify the route."
          title="Stop unavailable"
          tone="danger"
        />
      </FieldScreen>
    );
  }

  const work = tripStopWork(trip, stop.id);
  const location = stopLocationLine(stop);
  const phone = dialablePhone(stop.contactPhone);
  const directions = stopDirections(stop);
  const stopReached = ['Arrived', 'Working'].includes(stop.status);
  const departure = canDepartTripStop(trip, stop);
  const attention = projection?.attention ?? null;
  const attentionReviewable = attention
    ? tripIntentMayBeReviewed(attention)
    : false;

  const codEligible = (task: TripStopTask) =>
    task.phase === (task.load?.cod.collectionStage ?? 'Delivery') &&
    isFinalLoadDeliveryMovement({
      stage: task.load?.cod.collectionStage ?? 'Delivery',
      movementId: task.movement.id,
      loadId: task.movement.loadId,
      movements: trip.movements,
    });

  const codQueued = (task: TripStopTask) =>
    (loadIntents[task.movement.loadId] ?? []).some(
      (intent) =>
        intent.payload.kind === 'cod-report' &&
        intent.supersededAt === null &&
        intent.status !== 'done' &&
        collectionReportMatchesStage(task.load?.cod.paymentMethod ?? 'COD', intent.payload.value, task.phase) &&
        intent.payload.value.tripScope?.tripId === tripId &&
        intent.payload.value.tripScope.stopId === stopId &&
        intent.payload.value.tripScope.movementId === task.movement.id
    );

  const saveStopCommand = async (command: 'arrive_stop' | 'depart_stop') => {
    if (!sourceTrip) return;
    setStopBusy(true);
    setActionError(null);
    try {
      await queueTripExecution({
        tripId,
        stopId,
        command,
        snapshotVersion: sourceTrip.version,
        captureLocation: true,
      });
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : 'The stop action could not be saved.'
      );
    } finally {
      setStopBusy(false);
    }
  };

  const actOnMovement = async (
    task: TripStopTask,
    action: TripMovementAction
  ) => {
    const scope = { tripId, stopId, movementId: task.movement.id };
    if (action.kind === 'inspection') {
      router.push(
        inspectionRoute(
          task.movement.loadId,
          task.phase,
          task.movement.vehicleId,
          scope
        ) as unknown as Href
      );
      return;
    }
    if (action.kind === 'cod') {
      router.push(
        tripCodReportRoute({ loadId: task.movement.loadId, ...scope }) as unknown as Href
      );
      return;
    }
    if (action.kind !== 'command' || !sourceTrip) return;
    setBusyMovementId(task.movement.id);
    setActionError(null);
    try {
      await queueTripExecution({
        tripId,
        loadId: task.movement.loadId,
        movementId: task.movement.id,
        command: action.command,
        snapshotVersion: sourceTrip.version,
      });
    } catch (cause) {
      setActionError(
        cause instanceof Error
          ? cause.message
          : `The ${task.phase.toLowerCase()} action could not be saved.`
      );
    } finally {
      setBusyMovementId(null);
    }
  };

  const openExternal = async (url: string, failure: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Action unavailable', failure);
    }
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <View style={styles.heroCopy}>
            <Text
              maxFontSizeMultiplier={1.7}
              style={[styles.eyebrow, { color: palette.muted }]}>
              {trip.tripNumber} · STOP {stop.sequence}
            </Text>
            <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: palette.ink }]}>
              {stop.name}
            </Text>
          </View>
          <StatusIndicator
            label={readableStatus(stop.status)}
            tone={stop.status === 'Departed' ? 'success' : 'info'}
          />
        </View>
        {location ? (
          <Text
            maxFontSizeMultiplier={1.9}
            selectable
            style={[styles.location, { color: palette.muted }]}>
            {location}
          </Text>
        ) : null}
        {stop.contactName ? (
          <Text maxFontSizeMultiplier={1.8} style={[styles.contactName, { color: palette.ink }]}>
            Contact · {stop.contactName}
          </Text>
        ) : null}
      </View>

      {trip.loads.filter(load => load.cargoInspectionPolicy && trip.movements.some(movement => movement.loadId === load.id && (movement.pickupStopId === stop.id || movement.deliveryStopId === stop.id))).map(load => (
        <ExternalInspectionCard key={load.id} loadId={load.id} loadNumber={load.loadNumber}
          cargoInspectionPolicy={load.cargoInspectionPolicy!}
          status={trip.movements.filter(movement => movement.loadId === load.id).every(movement => movement.status === 'Delivered') ? 'Delivered' : load.status}
          vehicleIds={trip.movements.filter(movement => movement.loadId === load.id).map(movement => movement.vehicleId)}
          vehicles={trip.movements.filter(movement => movement.loadId === load.id).map(movement => ({ id: movement.vehicleId, rawVin: movement.vehicle.rawVin }))} />
      ))}
      <View style={styles.quickActions}>
        {phone ? (
          <QuickAction
            icon="phone.fill"
            label="Call"
            onPress={() =>
              void openExternal(
                `tel:${phone}`,
                'That number could not be called from this device.'
              )
            }
          />
        ) : null}
        {directions ? (
          <QuickAction
            icon="arrow.triangle.turn.up.right.diamond.fill"
            label="Directions"
            onPress={() =>
              void openExternal(
                mapDestinationUrl(directions),
                mapUnavailableMessage('destination')
              )
            }
          />
        ) : null}
        {!phone && !directions ? (
          <Text maxFontSizeMultiplier={1.9} style={[styles.noQuickActions, { color: palette.muted }]}>
            Dispatch has not provided a callable number or destination.
          </Text>
        ) : null}
      </View>

      {stop.exceptionReason ? (
        <FieldAlert
          detail={stop.exceptionReason}
          title="Stop exception"
          tone="danger"
        />
      ) : null}

      {['Planned', 'EnRoute'].includes(stop.status) ? (
        <View style={styles.stopAction}>
          <FieldAction
            disabled={stopBusy || projection?.attention !== null}
            haptic="confirmation"
            label={stopBusy ? 'Saving arrival…' : `Arrive at ${stop.name}`}
            onPress={() => void saveStopCommand('arrive_stop')}
          />
          <Text maxFontSizeMultiplier={1.9} style={[styles.actionHint, { color: palette.muted }]}>
            Saved on this {platformDeviceName}. Location captured.
          </Text>
        </View>
      ) : null}

      {actionError ? (
        <FieldAlert detail={actionError} title="Trip action not saved" tone="danger" />
      ) : null}
      <PtiWorkGateAction reason={attention?.reason} detail={attention?.detail} />
      {attention ? (
        <FieldAlert
          detail={
            attention.error ??
            'The office refused a queued Trip action. Resolve the requirement, then retry.'
          }
          title="Trip action needs attention"
          tone="danger"
        />
      ) : null}
      {attentionReviewable ? (
        <ActionRow
          isLast
          onPress={() => {
            if (stopBusy || !attention) return;
            setStopBusy(true);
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
              .finally(() => setStopBusy(false));
          }}
          title={stopBusy ? 'Reviewing updated Trip…' : 'Review updated Trip'}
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

      <TripStopTaskSection
        accessibilityLayout={accessibilityLayout}
        actionsBlocked={projection?.attention !== null}
        busyMovementId={busyMovementId}
        codEligible={codEligible}
        codQueued={codQueued}
        empty="No deliveries at this stop."
        onAction={(task, action) => void actOnMovement(task, action)}
        stopReached={stopReached}
        tasks={work.deliveries}
        title="Deliveries"
      />
      <TripStopTaskSection
        accessibilityLayout={accessibilityLayout}
        actionsBlocked={projection?.attention !== null}
        busyMovementId={busyMovementId}
        codEligible={codEligible}
        codQueued={codQueued}
        empty="No pickups at this stop."
        onAction={(task, action) => void actOnMovement(task, action)}
        stopReached={stopReached}
        tasks={work.pickups}
        title="Pickups"
      />

      {stop.driverNotes ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Driver notes" />
          <View style={[styles.noteCard, { backgroundColor: palette.surface }]}>
            <Text maxFontSizeMultiplier={1.9} style={[styles.note, { color: palette.ink }]}>
              {stop.driverNotes}
            </Text>
          </View>
        </View>
      ) : null}

      {['Arrived', 'Working'].includes(stop.status) ? (
        <View style={styles.stopAction}>
          <FieldAction
            disabled={!departure.allowed || stopBusy || projection?.attention !== null}
            haptic="confirmation"
            label={stopBusy ? 'Saving departure…' : `Depart ${stop.name}`}
            onPress={() => void saveStopCommand('depart_stop')}
            tone="secondary"
          />
          {departure.reason ? (
            <Text maxFontSizeMultiplier={1.9} style={[styles.actionHint, { color: palette.muted }]}>
              {departure.reason}
            </Text>
          ) : (
            <Text maxFontSizeMultiplier={1.9} style={[styles.actionHint, { color: palette.muted }]}>
              Saved on this {platformDeviceName}. Sends automatically.
            </Text>
          )}
        </View>
      ) : null}
    </FieldScreen>
  );
}

function QuickAction({
  icon,
  label,
  onPress,
}: {
  icon: ComponentProps<typeof SymbolView>['name'];
  label: string;
  onPress: () => void;
}) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityRole="button"
      onPress={onPress}
      // A quiet utility chip, not the primary action — Call/Directions used
      // to be solid Electric Blue pills, the loudest objects on a screen
      // whose real primary (Arrive/Depart) sits below in that same colour
      // (S11). `surfaceMuted` + `ink` reads as a secondary utility.
      pressedColor={palette.line}
      restColor={palette.surfaceMuted}
      style={styles.quickAction}>
      <SymbolView name={icon} size={17} tintColor={palette.ink} />
      <Text maxFontSizeMultiplier={1.8} style={[styles.quickActionText, { color: palette.ink }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

function stopLocationLine(stop: MobileTripWorkStop): string | null {
  const locality = [stop.city, stop.state, stop.postalCode].filter(Boolean).join(', ');
  return [stop.address, locality || null].filter(Boolean).join(' · ') || null;
}

function dialablePhone(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.replace(/[^\d+]/g, '');
  return normalized.replace(/\D/g, '').length >= 10 ? normalized : null;
}

function stopDirections(stop: MobileTripWorkStop): string | null {
  if (stop.latitude !== null && stop.longitude !== null) {
    return `${stop.latitude},${stop.longitude}`;
  }
  return stopLocationLine(stop);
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
  eyebrow: { ...mobileTypography.overline },
  title: { ...mobileTypography.screenTitle },
  location: { ...mobileTypography.body },
  contactName: { ...mobileTypography.bodyStrong },
  quickActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  quickAction: {
    alignItems: 'center',
    borderCurve: 'continuous',
    borderRadius: mobileRadius.control,
    flexDirection: 'row',
    gap: 7,
    minHeight: 48,
    paddingHorizontal: 16,
  },
  quickActionText: { ...mobileTypography.label },
  noQuickActions: { ...mobileTypography.body },
  section: { gap: 12 },
  stopAction: { gap: 7 },
  actionHint: { ...mobileTypography.micro },
  noteCard: { borderCurve: 'continuous', borderRadius: mobileRadius.card, padding: 16 },
  note: { ...mobileTypography.body },
});
