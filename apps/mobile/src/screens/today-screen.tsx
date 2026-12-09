import { ExternalInspectionInbox } from "@/external-inspection/external-inspection-inbox";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { useRouter } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAlert,
  FieldScreen,
  ScreenIdentityHeader,
  SectionHeader,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { cents, formatLongLocalDate, formatMoney, shortLocation } from '@/domain/format';
import { todayModel } from '@/domain/today';
import {
  driverAvailabilityBadge,
  driverQueue,
  queueEntryPlace,
  type DriverQueueEntry,
} from './today-screen-contract';
import { currentTrips, directWorkSummary } from '@/domain/trip-work';
import type { DashboardMetricKey } from '@/domain/types';
import { loadRoute, tripRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { OperationsTodayScreen } from './operations-today-screen';
import { PtiTodayCard } from './pti-today-card';
import { TodayNextStop } from './today-next-stop';
import { TripTodayInstrument } from './trip-today-instrument';

export function TodayScreen() {
  const { profile } = useApp();

  return profile.role === 'driver' ? <DriverTodayScreen /> : <OperationsTodayScreen />;
}

function DriverTodayScreen() {
  const router = useRouter();
  const field = useMobilePalette();
  const { fontScale, width } = useWindowDimensions();
  const { profile, loads, directWorkLoads, trips, error, isDemo } = useApp();
  // ONE membership answer, decided in `today-screen-contract.ts` and asserted in
  // node. The screen no longer intersects two lists — see the module comment.
  const queue = driverQueue({ directWorkLoads, loads, isDemo });
  const otherWorkCount = queue.length;
  // The hero card needs the full loads record; a queue entry without one is
  // still real work and keeps its row below.
  const nextLoad = queue.find((entry) => entry.load !== null)?.load ?? null;
  const activeTrips = currentTrips(trips);
  const hasTrips = activeTrips.length > 0;
  const directSummary = isDemo ? null : directWorkSummary(directWorkLoads);
  const stats = todayModel('driver', loads).metrics;
  // Match on the stable key, never on the label. Matching on copy is how this
  // strip silently rendered an em dash for the driver's pay when the label was
  // reworded — tsc, tests and lint all stayed green.
  const fact = (key: DashboardMetricKey) =>
    stats.find((metric) => metric.key === key) ?? null;
  // Take the WORDING from the metric too, not just the number. The strip used
  // to caption this money "Assigned pay" while the metric behind it counted
  // active loads only; two names for one figure is how a driver reads a number
  // as a promise it never made.
  const payFact = fact('driver.pay');
  const codFact = fact('driver.cod');
  const payValue = directSummary
    ? formatMoney(
        directSummary.confirmedPayCents === null
          ? null
          : cents(directSummary.confirmedPayCents)
      )
    : (payFact?.value ?? '—');
  const cod = directSummary
    ? formatMoney(
        directSummary.codDueCents === null ? null : cents(directSummary.codDueCents)
      )
    : (codFact?.value ?? '—');
  const codWarning = directSummary
    ? (directSummary.codDueCents ?? 0) > 0
    : codFact?.tone === 'warning';
  const compact = width < 360;
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  // The badge mirrors the driver's LIVE dispatch availability (set on the
  // More tab or by the office), not a hardcoded phase. Legacy profiles
  // without the availability block fall back to the old static label.
  //
  // LABEL AND TONE MOVE TOGETHER. `ScreenIdentityHeader` defaults `badgeTone`
  // to 'success', so passing only the label drew "Off duty" and "On route" in
  // the same green dot as "Available" — green is reserved for terminal-good
  // (spec §4), and a driver who has gone off duty reading a green badge is
  // being told the opposite of their own state. Decided in
  // `today-screen-contract.ts` so it is asserted in node.
  const availability = driverAvailabilityBadge(
    profile.driverAvailability?.status ?? null
  );
  const availabilityLabel = availability.label;

  return (
    <FieldScreen contentContainerStyle={driverStyles.content}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        badgeAccessibilityLabel={
          hasTrips
            ? `${availabilityLabel}. ${activeTrips.length} current Trips and ${otherWorkCount} other loads`
            : `${availabilityLabel}. ${otherWorkCount} active loads`
        }
        badgeLabel={availabilityLabel}
        badgeTone={availability.tone}
        eyebrow={profile.organizationName}
        subtitle={formatLongLocalDate()}
        title="Today"
      />

      {error ? (
        <FieldAlert
          detail="Showing the last synced route."
          title="Live data unavailable"
        />
      ) : null}

      {activeTrips.length > 1 ? (
        <FieldAlert
          detail={`You have ${activeTrips.length} current Trips. Dispatch must choose the active plan; none is hidden.`}
          title="Dispatch conflict"
          tone="danger"
        />
      ) : null}

      {/* The next stop comes FIRST. `PtiTodayCard` returns null while its query
          is pending, so above the primary action it reflowed the driver's one
          button on every cold start. */}
      {hasTrips ? (
        <View style={driverStyles.tripStack}>
          {activeTrips.map((trip) => (
            <TripTodayInstrument
              key={trip.id}
              onPress={() => router.push(tripRoute(trip.id))}
              trip={trip}
            />
          ))}
        </View>
      ) : nextLoad ? (
        <TodayNextStop
          accessibilityLayout={accessibilityLayout}
          compact={compact}
          load={nextLoad}
        />
      ) : queue.length > 0 ? null : (
        <View style={[driverStyles.emptyInstrument, { backgroundColor: field.routeInstrument }]}>
          <SymbolView name="checkmark.circle.fill" tintColor={field.success} size={30} />
          <Text
            maxFontSizeMultiplier={1.8}
            style={[driverStyles.emptyInstrumentTitle, { color: field.routeInstrumentInk }]}>
            No active loads
          </Text>
          <Text style={[driverStyles.emptyInstrumentBody, { color: field.routeInstrumentMuted }]}>
            No active loads are assigned to you.
          </Text>
        </View>
      )}

      <PtiTodayCard />
      <ExternalInspectionInbox />

      <View style={driverStyles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail={hasTrips ? `${otherWorkCount} outside Trips` : `${otherWorkCount} remaining`}
          title={hasTrips ? 'Other work' : 'Route queue'}
        />
        {/* Flat rows directly on the canvas — no wrapping card (rule: "no
            card wrap, whitespace only at section boundaries", matching
            `operations-today-screen.tsx`'s WatchListRow). */}
        {otherWorkCount > 0 ? (
          <View>
            {queue.map((entry, index) => (
              <RouteQueueRow
                accessibilityLayout={accessibilityLayout}
                entry={entry}
                field={field}
                index={index}
                isLast={index === queue.length - 1}
                key={entry.id}
                onPress={() => router.push(loadRoute(entry.id))}
              />
            ))}
          </View>
        ) : (
          <Text style={[driverStyles.queueEmpty, { color: field.muted }]}>
            {hasTrips ? 'No direct loads outside your Trips.' : 'No assignments.'}
          </Text>
        )}
      </View>

      <View style={driverStyles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Pay and collections" />
        {/* Two ledger rows — label left, tabular amount right, one hairline
            above the block (the driver-earnings pattern, spec §2/§9). The
            three-cell stat strip and its "Active loads" count are gone. */}
        <View style={[driverStyles.ledger, { borderTopColor: field.line }]}>
          <LedgerRow
            field={field}
            label={payFact?.shortLabel ?? 'Active pay'}
            value={payValue}
          />
          <LedgerRow
            field={field}
            label={codFact?.shortLabel ?? 'COD due'}
            value={cod}
            warn={codWarning}
          />
        </View>
      </View>
    </FieldScreen>
  );
}

type FieldPalette = MobilePalette;

function RouteQueueRow({
  accessibilityLayout,
  entry,
  field,
  index,
  isLast,
  onPress,
}: {
  accessibilityLayout: boolean;
  entry: DriverQueueEntry;
  field: FieldPalette;
  index: number;
  isLast: boolean;
  onPress: () => void;
}) {
  // Which end of the lane is next is a contract decision, not a copy of the
  // workflow vocabulary kept in a screen file.
  const place = queueEntryPlace(entry);
  const action = entry.actionLabel ?? 'Complete';

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${index + 1}. ${action} ${entry.vehicleLabel ?? 'vehicle'} in ${place}`}
      onPress={onPress}
      style={({ pressed }) => [
        driverStyles.queueRow,
        accessibilityLayout && driverStyles.queueRowAccessibility,
        !isLast && { borderBottomColor: field.line, borderBottomWidth: StyleSheet.hairlineWidth },
        { backgroundColor: pressed ? field.canvas : 'transparent' },
      ]}>
      <View
        style={[
          driverStyles.sequence,
          accessibilityLayout && driverStyles.sequenceAccessibility,
          { borderColor: index === 0 ? field.action : field.line },
        ]}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[driverStyles.sequenceText, { color: index === 0 ? field.action : field.muted }]}>
          {index + 1}
        </Text>
      </View>
      <View style={driverStyles.queueCopy}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[driverStyles.queueAction, { color: field.ink }]}>
          {action} · {shortLocation(place)}
        </Text>
        <Text
          maxFontSizeMultiplier={1.9}
          numberOfLines={accessibilityLayout ? 2 : 1}
          style={[driverStyles.queueVehicle, { color: field.muted }]}>
          {entry.vehicleLabel ?? `${entry.vehicleCount || 1} vehicle`} · {entry.loadNumber ?? 'Unnumbered'}
        </Text>
      </View>
      {entry.isCod ? (
        <Text maxFontSizeMultiplier={1.8} style={[driverStyles.codWord, { color: field.warning }]}>
          COD
        </Text>
      ) : null}
      <SymbolView name="chevron.right" tintColor={field.faint} size={13} />
    </Pressable>
  );
}

/** One ledger row — label left, tabular amount right (the driver-earnings
 *  pattern, spec §2/§9). The label turns amber only when `warn` is true;
 *  the amount itself never recolours. */
function LedgerRow({
  field,
  label,
  value,
  warn = false,
}: {
  field: FieldPalette;
  label: string;
  value: string;
  warn?: boolean;
}) {
  return (
    <View style={driverStyles.ledgerRow}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[driverStyles.ledgerLabel, { color: warn ? field.warning : field.muted }]}>
        {label}
      </Text>
      <Text
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.7}
        minimumFontScale={0.72}
        numberOfLines={1}
        style={[driverStyles.ledgerValue, { color: field.ink }]}>
        {value}
      </Text>
    </View>
  );
}

const driverStyles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  tripStack: { gap: 12 },
  emptyInstrument: { borderRadius: mobileRadius.card, padding: 22, gap: 7, alignItems: 'flex-start' },
  emptyInstrumentTitle: { ...mobileTypography.titleLarge },
  emptyInstrumentBody: { ...mobileTypography.body },
  section: { gap: 12 },
  queueRow: { minHeight: 68, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 11 },
  queueRowAccessibility: { alignItems: 'flex-start', paddingVertical: 16 },
  sequence: { width: 30, height: 30, borderWidth: 1.5, borderRadius: mobileRadius.pill, alignItems: 'center', justifyContent: 'center' },
  sequenceAccessibility: { marginTop: 2 },
  sequenceText: { ...mobileTypography.label, fontVariant: ['tabular-nums'] },
  queueCopy: { flex: 1, minWidth: 0, gap: 3 },
  queueAction: { ...mobileTypography.bodyStrong },
  queueVehicle: { ...mobileTypography.meta },
  codWord: { ...mobileTypography.label },
  queueEmpty: { paddingVertical: 20, textAlign: 'center', ...mobileTypography.body },
  // Two ledger rows, one hairline above the block — the driver-earnings
  // pattern (spec §2/§9). No per-row separator, no dividers between figures.
  ledger: {
    gap: 4,
    marginTop: 4,
    paddingTop: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
  },
  ledgerLabel: { ...mobileTypography.meta },
  ledgerValue: { ...mobileTypography.numeric },
});
