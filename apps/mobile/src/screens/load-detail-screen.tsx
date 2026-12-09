import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DriverWorkflowPanel } from '@/components/driver-workflow-panel';
import { DriverLocationSharingPanel } from '@/components/driver-location-sharing-panel';
import { OperationsActivityPanel } from '@/components/operations-activity-panel';
import { OfficeLoadActions } from '@/components/office-load-actions';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAction,
  FieldPressable,
  FieldScreen,
  SectionHeader,
  StatusIndicator,
  StopTimeline,
  containerFor,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { formatMoney } from '@/domain/format';
import type { InspectionPhase, MobileLoad } from '@/domain/types';
import {
  nextVehicleAwaitingInspection,
  vehiclesAwaitingInspection,
} from '@/domain/vehicle-progress';
import { LoadRouteMap } from '@/maps/load-route-map';
import {
  canReportCodForRole,
  loadListRouteForRole,
} from '@/navigation/role-navigation';
import {
  codReportRoute,
  inspectionRoute,
  mobileRoutes,
} from '@/navigation/routes';
import { mapDestinationUrl, mapUnavailableMessage } from '@/lib/map-links';
import { searchArchiveLoads } from '@/lib/use-load-archive-search';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import {
  inspectionSectionContent,
  loadHandoffNotes,
  loadIdentitySummary,
  loadMoneyRows,
  timelineRailStops,
  type InspectionSectionContent,
  type LoadMoneyRow,
} from './load-detail-contract';

type DetailPalette = MobilePalette;

export function LoadDetailScreen() {
  const detail = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getLoad, profile, workflowPending } = useApp();
  const { loadIntents, queueVehicleMissing, queueWorkflow } = useOfflineSync();
  const localLoad = getLoad(id);
  const [archiveLoad, setArchiveLoad] = useState<MobileLoad | null>(null);
  const [isLoadingArchive, setIsLoadingArchive] = useState(false);

  useEffect(() => {
    if (localLoad || !id) return;
    let active = true;
    const timer = setTimeout(() => {
      if (!active) return;
      setIsLoadingArchive(true);
      searchArchiveLoads(id, [])
        .then((results) => {
          if (!active) return;
          const matched = results.find((r) => r.id === id || r.loadNumber === id);
          if (matched) setArchiveLoad(matched);
        })
        .catch(() => {})
        .finally(() => {
          if (active) setIsLoadingArchive(false);
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, localLoad]);

  const load = localLoad ?? archiveLoad;

  if (!load) {
    if (isLoadingArchive) {
      return (
        <View style={[styles.missing, { backgroundColor: detail.canvas }]}>
          <ActivityIndicator color={detail.action} size="large" />
          <Text style={[styles.missingBody, { color: detail.muted, marginTop: 16 }]}>
            Loading load details…
          </Text>
        </View>
      );
    }

    const missingSignal = containerFor(detail, 'neutral');
    return (
      <View style={[styles.missing, { backgroundColor: detail.canvas }]}>
        <View style={[styles.missingMark, { backgroundColor: missingSignal.fill }]}>
          <SymbolView name="doc.text.magnifyingglass" tintColor={missingSignal.glyph} size={30} />
        </View>
        <Text maxFontSizeMultiplier={1.8} style={[styles.missingTitle, { color: detail.ink }]}>
          Load unavailable
        </Text>
        <Text maxFontSizeMultiplier={2} style={[styles.missingBody, { color: detail.muted }]}>
          This load is outside your current scope or has not synced to this phone.
        </Text>
        <View style={styles.missingAction}>
          <FieldAction
            label="Return to loads"
            // The list this role actually has. `mobileRoutes.loads` is
            // invisible to an accountant or a readonly viewer, so the one
            // escape from an out-of-scope load dismissed them onto a tab
            // that is not there.
            onPress={() =>
              router.dismissTo(mobileRoutes[loadListRouteForRole(profile.role)])
            }
          />
        </View>
      </View>
    );
  }

  const inspectionPhase = nextInspectionPhase(load);
  // Send the driver to the next vehicle that still needs evidence, not to the
  // one validate-vin happened to pin. The workflow pins a single vehicleId,
  // but the server gate requires every assigned vehicle — so on a multi-car
  // load the pinned id sent the driver back to a vehicle already signed while
  // the load stayed blocked on the ones that were not.
  const nextAwaiting = inspectionPhase
    ? nextVehicleAwaitingInspection(load, inspectionPhase)
    : null;
  const vehicleId =
    nextAwaiting?.id ??
    load.workflow.vehicleId ??
    (load.vehicles.length === 1 ? load.vehicles[0].id : undefined);
  // `driverCanInspect` was here and is gone with it. It re-derived, from raw
  // workflow states, the same question `stopActionForLoad` answers — and drifted
  // from the server the moment the states changed. A driver working a stop is
  // now redirected to the Stop Workspace before this screen renders at all, so
  // the panel below has no second entry into the work to gate.
  const canReportCod = canReportCodForRole(profile.role);
  const identity = loadIdentitySummary(load);
  const moneyRows = loadMoneyRows(load, profile.role);
  // Something is genuinely unsent for THIS load only when the offline queue
  // actually carries an intent for it — the old copy said "saved evidence
  // remains available offline" unconditionally, which was a permanent
  // reassurance about a sync queue that was very often already empty.
  const hasUnsentEvidence = (loadIntents[load.id]?.length ?? 0) > 0;
  const inspectionContent = inspectionSectionContent(load, inspectionPhase, hasUnsentEvidence);
  const noteRows = loadHandoffNotes(load);
  const delaySignal = containerFor(detail, 'warning');

  const openExternal = async (url: string, failureMessage: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Action unavailable', failureMessage);
    }
  };

  const openMap = (address: string | null, fallback: string) =>
    openExternal(
      mapDestinationUrl(address ?? fallback),
      mapUnavailableMessage('destination')
    );

  const openCall = (phone: string, label: string) =>
    openExternal(`tel:${phone}`, `${label} could not be called from this device.`);

  return (
    <FieldScreen style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <View style={[styles.identityRow, accessibilityLayout && styles.identityRowAccessibility]}>
          <Text maxFontSizeMultiplier={1.7} style={[styles.vehicleLine, { color: detail.ink }]}>
            {identity.vehicleLine}
          </Text>
          <StatusIndicator label={identity.statusLabel} tone={identity.statusTone} />
        </View>
        {identity.vinLine ? (
          <Text
            accessibilityLabel={identity.vinAccessibilityLabel ?? undefined}
            maxFontSizeMultiplier={1.7}
            selectable
            style={[styles.vin, { color: detail.muted }]}>
            {identity.vinLine}
          </Text>
        ) : null}
        <Text maxFontSizeMultiplier={1.8} style={[styles.customer, { color: detail.muted }]}>
          {identity.customerName}
        </Text>

        {load.delayReason ? (
          <View
            accessibilityRole="alert"
            style={[styles.alert, { backgroundColor: delaySignal.fill, borderColor: delaySignal.ink }]}>
            <SymbolView name="exclamationmark.triangle.fill" tintColor={delaySignal.glyph} size={17} />
            <Text maxFontSizeMultiplier={2} style={[styles.alertText, { color: delaySignal.ink }]}>
              {load.delayReason}
            </Text>
          </View>
        ) : null}
      </View>

      {profile.role !== 'driver' ? <OfficeLoadActions load={load} /> : null}

      {profile.role === 'driver' ? (
        <>
          {/* A11's temporary "Open stop" button was here. It existed only so the
              Workspace was reachable before this screen redirected; keeping it
              beside the redirect would be the second entry the redirect exists
              to delete. */}
          {/* DURABLE, both of them. These used to be direct POSTs, so a driver
              on a dead radio lost the tap — and, for the VIN sheet, seventeen
              typed characters — with nothing preserving the intent. They now
              land in SQLite first and drain on the app's own sync triggers. */}
          <DriverWorkflowPanel
            load={load}
            onCommand={(command, options) =>
              queueWorkflow(load.id, command, {
                ...(options?.vin ? { vin: options.vin } : {}),
                ...(options?.vehicleId ? { vehicleId: options.vehicleId } : {}),
                captureLocation: options?.captureLocation ?? false,
              })
            }
            onOpenInspection={(phase, targetVehicleId) =>
              router.push(
                inspectionRoute(load.id, phase, targetVehicleId ?? vehicleId)
              )
            }
            onReportVehicleMissing={(targetVehicleId, summary) =>
              queueVehicleMissing(load.id, targetVehicleId, summary)
            }
            working={workflowPending}
          />
          <DriverLocationSharingPanel
            accessibilityLayout={accessibilityLayout}
            loadId={load.id}
          />
        </>
      ) : null}

      <View style={styles.section}>
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Movement" />
        <LoadRouteMap
          coordinates={{
            originLat: load.originLat,
            originLng: load.originLng,
            destLat: load.destLat,
            destLng: load.destLng,
          }}
          loadId={load.id}
          loadNumber={load.loadNumber}
        />
        <StopTimeline
          accessibilityLayout={accessibilityLayout}
          onCall={(stopId) => {
            const pickup = stopId === 'pickup';
            const phone = pickup ? load.originContact : load.destinationContact;
            if (phone) void openCall(phone, pickup ? 'Pickup contact' : 'Delivery contact');
          }}
          onRoute={(stopId) => {
            const pickup = stopId === 'pickup';
            void openMap(
              pickup ? load.originAddress : load.destinationAddress,
              pickup ? load.origin : load.destination
            );
          }}
          stops={timelineRailStops(load)}
        />
      </View>

      {/* Read-only. This was a tappable card into the inspection — a second
          live entry into the driver's work, beside the Stop Workspace. The
          redirect above is the one way in now (C-26). */}
      <InspectionPanel content={inspectionContent} detail={detail} />

      <OperationsActivityPanel loadId={load.id} />

      {noteRows.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Handoff notes" />
          <View>
            {noteRows.map((note, index) => (
              <NoteLine
                detail={detail}
                key={note.id}
                label={note.label}
                last={index === noteRows.length - 1}
                value={note.value}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          title={profile.role === 'driver' ? 'Settlement' : 'Financials'}
        />
        <View>
          {moneyRows.map((row, index) => (
            <MoneyRow
              detail={detail}
              key={row.id}
              last={index === moneyRows.length - 1}
              row={row}
            />
          ))}
        </View>
        {load.isCod && canReportCod ? (
          <FieldPressable
            accessibilityRole="button"
            accessibilityLabel={`Report COD for load ${load.loadNumber ?? load.id}`}
            onPress={() => router.push(codReportRoute(load.id))}
            restColor={detail.surfaceMuted}
            style={styles.codAction}>
            <SymbolView name="banknote" tintColor={detail.warning} size={20} />
            <View style={styles.codActionCopy}>
              <Text maxFontSizeMultiplier={1.7} style={[styles.codActionTitle, { color: detail.ink }]}>
                Report COD
              </Text>
              <Text maxFontSizeMultiplier={2} style={[styles.codActionBody, { color: detail.muted }]}>
                Record the cash collected at delivery for office review.
              </Text>
            </View>
            <SymbolView name="arrow.right" tintColor={detail.action} size={19} />
          </FieldPressable>
        ) : null}
      </View>
    </FieldScreen>
  );
}

/**
 * Which phase this LOAD is in, which is not the same question as what the
 * newest inspection says.
 *
 * Reading `load.inspection` alone answered for one car. On a four-vehicle load
 * the moment the driver signed the first one, this screen decided the whole
 * load had moved to Delivery — labelling the pickup stop "Evidence signed" and
 * greying out the inspection entry — while the workflow panel next to it still
 * read "Confirm pickup inspection · 1 of 4 vehicles inspected". Two panels on
 * one screen disagreeing about the same load is the shape of the dead end this
 * track keeps hitting: the driver is told the work is done and given nothing
 * to tap.
 *
 * The phase is owned by whether any vehicle still owes evidence.
 */
function nextInspectionPhase(load: MobileLoad): InspectionPhase | null {
  if (vehiclesAwaitingInspection(load, 'Pickup').length > 0) return 'Pickup';
  if (vehiclesAwaitingInspection(load, 'Delivery').length > 0) return 'Delivery';
  // No per-vehicle rows: a legacy single-VIN load still reads its one inspection.
  if (load.vehicles.length === 0) {
    if (load.inspection?.deliverySignedAt) return null;
    return load.inspection?.pickupSignedAt ? 'Delivery' : 'Pickup';
  }
  return null;
}

/**
 * `content.mode` decides the whole shape here (see
 * `inspectionSectionContent` in `load-detail-contract.ts`): `'prominent'`
 * keeps the Midnight instrument card this panel always drew; `'compact'` is
 * the true empty case, where an instrument card would be decoration around
 * nothing, so it collapses to the same dot-plus-word idiom `StatusIndicator`
 * already draws everywhere else on this screen.
 */
function InspectionPanel({
  content,
  detail,
}: {
  content: InspectionSectionContent;
  detail: DetailPalette;
}) {
  if (content.mode === 'compact') {
    return (
      <View style={styles.section}>
        <View style={styles.inspectionCompactRow}>
          <StatusIndicator
            label={content.title}
            tone={content.complete ? 'success' : 'neutral'}
          />
          <Text style={[styles.inspectionCompactBody, { color: detail.muted }]}>
            {content.body}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.inspectionPanel, { backgroundColor: detail.instrumentDeep }]}>
      {/* This panel is a Midnight instrument, so its action takes Bright Cyan
          rather than the light-surface Operational Cyan (handoff §6.1). The
          complete state stays on the success feedback pair. */}
      <View
        style={[
          styles.inspectionIcon,
          { backgroundColor: content.complete ? detail.successSoft : detail.instrumentAction },
        ]}>
        <SymbolView
          name={content.complete ? 'checkmark.seal.fill' : 'camera.fill'}
          tintColor={content.complete ? detail.success : detail.onInstrumentAction}
          size={22}
        />
      </View>
      <View style={styles.inspectionCopy}>
        <Text maxFontSizeMultiplier={1.7} style={[styles.inspectionTitle, { color: detail.instrumentInk }]}>
          {content.title}
        </Text>
        <Text maxFontSizeMultiplier={2} style={[styles.inspectionBody, { color: detail.instrumentDeepMuted }]}>
          {content.body}
        </Text>
      </View>
    </View>
  );
}

function NoteLine({
  detail,
  label,
  last = false,
  value,
}: {
  detail: DetailPalette;
  label: string;
  last?: boolean;
  value: string;
}) {
  return (
    <View style={[styles.noteLine, !last && { borderBottomColor: detail.line, borderBottomWidth: StyleSheet.hairlineWidth }]}>
      <Text maxFontSizeMultiplier={1.7} style={[styles.noteLabel, { color: detail.faint }]}>
        {label}
      </Text>
      <Text maxFontSizeMultiplier={2} style={[styles.noteValue, { color: detail.ink }]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * A flat settlement/financials row: label + optional warning dot on the
 * left, amount on the right. The amount NEVER changes color for tone — the
 * dot/label carries the signal (C-5 money display law: status recolors the
 * word, not the number).
 */
function MoneyRow({
  detail,
  last,
  row,
}: {
  detail: DetailPalette;
  last: boolean;
  row: LoadMoneyRow;
}) {
  return (
    <View
      style={[
        styles.moneyRow,
        !last && { borderBottomColor: detail.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.moneyRowLabel}>
        {row.tone === 'warning' ? (
          <View style={[styles.moneyRowDot, { backgroundColor: detail.warning }]} />
        ) : null}
        <Text maxFontSizeMultiplier={1.8} style={[styles.moneyRowLabelText, { color: detail.muted }]}>
          {row.label}
        </Text>
      </View>
      <Text
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.6}
        minimumFontScale={0.72}
        numberOfLines={1}
        style={[styles.moneyRowValue, { color: detail.ink }]}>
        {row.valueText ?? formatMoney(row.valueCents)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 8,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  missingMark: { width: 64, height: 64, borderRadius: mobileRadius.card, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  missingTitle: { ...mobileTypography.titleLarge, textAlign: 'center' },
  missingBody: { maxWidth: 320, ...mobileTypography.body, textAlign: 'center' },
  missingAction: { marginTop: 12 },
  // A row sitting on the canvas — fill contrast does the work, no hairline
  // outline (rule 5). Secondary in weight to the driver workflow panel's own
  // action, so it takes the quiet filled treatment.
  codAction: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: mobileRadius.control,
    marginTop: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  codActionCopy: { flex: 1, minWidth: 0 },
  codActionTitle: { ...mobileTypography.bodyStrong },
  codActionBody: { ...mobileTypography.meta, marginTop: 2 },
  hero: { gap: 6 },
  identityRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  identityRowAccessibility: { flexDirection: 'column', alignItems: 'flex-start', gap: 6 },
  vehicleLine: { flex: 1, ...mobileTypography.title },
  vin: { ...mobileTypography.meta, fontVariant: ['tabular-nums'] },
  customer: { ...mobileTypography.meta },
  alert: { borderWidth: 1, borderRadius: mobileRadius.control, padding: 11, flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 8 },
  alertText: { flex: 1, ...mobileTypography.label },
  section: { gap: 10 },
  inspectionPanel: { minHeight: 96, borderRadius: mobileRadius.card, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 13 },
  inspectionIcon: { width: 44, height: 44, borderRadius: mobileRadius.control, alignItems: 'center', justifyContent: 'center' },
  inspectionCopy: { flex: 1, minWidth: 0, gap: 4 },
  inspectionTitle: { ...mobileTypography.sectionTitle },
  inspectionBody: { ...mobileTypography.meta },
  inspectionCompactRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 24 },
  inspectionCompactBody: { flex: 1, minWidth: 0, ...mobileTypography.meta },
  noteLine: { paddingVertical: 13, gap: 5 },
  noteLabel: { ...mobileTypography.overline },
  noteValue: { ...mobileTypography.label },
  moneyRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 12 },
  moneyRowLabel: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  moneyRowLabelText: { ...mobileTypography.meta, flexShrink: 1 },
  moneyRowDot: { width: 7, height: 7, borderRadius: mobileRadius.pill },
  moneyRowValue: { ...mobileTypography.numeric },
});
