import { PtiWorkGateAction } from '@/pti/pti-work-gate-action';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { workflowView } from '@billingclerk/shared/mobile/workflow-contract';
import { collectionReportMatchesStage } from '@billingclerk/shared/collection-method';
import { formatUSD } from '@billingclerk/shared/money';
import {
  ACCESSIBILITY_LAYOUT_SCALE, FieldAction, FieldAlert, ScreenIdentityHeader, mobileSpacing, mobileTypography,
  useMobilePalette,
} from '@/design';
import type { MobileLoad } from '@/domain/types';
import { stopIdentity, stopPhaseForLoad } from '@/domain/stop';
import { ExternalInspectionCard } from '@/external-inspection/external-inspection-card';
import { collectionPromptConflict } from '@/domain/trip-cod';
import { codPromptQueryKey, fetchCodPrompt } from '@/lib/finance';
import { codReportRoute } from '@/navigation/routes';
import { effectiveWorkflowState } from '@/offline/driver-outbox-contract';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';

/** The broker owns cargo inspection; this screen records physical movement. */
export function ExternalLoadWorkspace({ load }: { load: MobileLoad }) {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const router = useRouter();
  const { authenticationKey, isDemo, profile } = useApp();
  const { loadIntents, loadSummaries, queueWorkflow, retryNow } = useOfflineSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intents = loadIntents[load.id] ?? [];
  const state = effectiveWorkflowState(load.workflow.state, intents, 'external');
  const workflow = workflowView(state, null, 'external');
  const phase = stopPhaseForLoad({ ...load, workflow });
  const identity = stopIdentity(load, phase);
  const summary = loadSummaries[load.id];
  const collectionStage = load.collectionStage ?? 'Delivery';
  const collectionDue = load.isCod && collectionStage === phase;
  const cashQuery = useQuery({
    queryKey: codPromptQueryKey(authenticationKey, load.id),
    enabled: collectionDue && !isDemo && authenticationKey !== null,
    queryFn: () => fetchCodPrompt(load.id),
  });
  const report = cashQuery.data?.prompt.existing;
  const method = load.paymentMethod ?? (load.isCod ? 'COD' : 'BILL');
  const localReport = intents.some(intent => intent.kind === 'cod-report' &&
    intent.payload.kind === 'cod-report' && intent.supersededAt === null &&
    ['queued', 'syncing', 'retryable', 'done'].includes(intent.status) &&
    !intent.payload.value.tripScope &&
    collectionReportMatchesStage(method, intent.payload.value, phase));
  const cashConflict = cashQuery.data ? collectionPromptConflict(cashQuery.data.prompt, profile.driverId, null) : null;
  const cashResolved = !collectionDue || (!cashConflict && (localReport || collectionReportMatchesStage(method, report, phase)));
  const closing = workflow.nextCommand === 'start-transit' || workflow.nextCommand === 'complete';
  const needsCollection = closing && !cashResolved;
  const advance = async () => {
    if (!workflow.nextCommand) return;
    setBusy(true);
    setError(null);
    try {
      await queueWorkflow(load.id, workflow.nextCommand, { captureLocation: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This movement could not be saved.');
    } finally { setBusy(false); }
  };
  const retry = async () => {
    setBusy(true);
    try { await retryNow(load.id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Sync could not finish.'); }
    finally { setBusy(false); }
  };
  if (!load.cargoInspectionPolicy) return null;
  return (
    <ScrollView style={{ backgroundColor: palette.canvas }} contentContainerStyle={styles.content}>
      <ScreenIdentityHeader accessibilityLayout={fontScale >= ACCESSIBILITY_LAYOUT_SCALE} eyebrow={phase === 'Pickup' ? 'Pickup' : 'Delivery'} title={identity.placeLine} subtitle={identity.addressLine ?? undefined} />
      <Text style={[styles.meta, { color: palette.muted }]}>{load.loadNumber ?? 'Load'} · {identity.vehicleCount} vehicle{identity.vehicleCount === 1 ? '' : 's'}</Text>
      {identity.instructions ? <Text style={[styles.body, { color: palette.ink }]}>{identity.instructions}</Text> : null}
      <ExternalInspectionCard loadId={load.id} loadNumber={load.loadNumber}
        cargoInspectionPolicy={load.cargoInspectionPolicy}
        status={state === 'Completed' ? 'Delivered' : load.status}
        vehicleIds={load.vehicles.map(vehicle => vehicle.id)} vehicles={load.vehicles} vin={load.vin} vehicleCount={identity.vehicleCount} />
      <PtiWorkGateAction reason={summary?.reason} detail={summary?.reasonDetail} />
      {cashConflict ? <FieldAlert title="Collection needs dispatch review" detail={cashConflict} /> : null}
      {collectionDue && !cashConflict ? (
        <View style={styles.stack}>
          <FieldAlert tone="warning" title={method === 'COP' ? 'Collect at pickup' : 'Collect at delivery'}
            detail={`${load.codAmountCents === null ? 'Amount needs dispatch confirmation' : `${formatUSD(load.codAmountCents)} due`}${load.collectionPayer ? ` · ${load.collectionPayer}` : ''}. ${cashResolved ? 'Collection outcome recorded.' : 'Record what you received, including if you could not collect.'}`} />
          <FieldAction label={cashResolved ? 'View collection report' : `Report ${method} collection`}
            onPress={() => router.push(codReportRoute(load.id) as unknown as Href)} />
        </View>
      ) : null}
      {summary?.reasonError ? <FieldAlert tone="warning" title="This stop needs attention" detail={summary.reasonError} /> : null}
      {error ? <FieldAlert tone="warning" title="Could not continue" detail={error} /> : null}
      {workflow.nextCommand ? <FieldAction label={workflow.nextActionLabel ?? 'Continue'} disabled={busy || needsCollection}
        onPress={() => { void advance(); }} /> : <Text style={[styles.body, { color: palette.ink }]}>Delivery recorded{load.status !== 'Delivered' ? ' on this phone · waiting to sync' : ''}.</Text>}
      {needsCollection ? <Text style={[styles.meta, { color: palette.muted }]}>Record the collection outcome before confirming this stop.</Text> : null}
      {summary?.reasonError ? <FieldAction label="Try sync again" disabled={busy} onPress={() => { void retry(); }} /> : null}
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  content: { padding: mobileSpacing[5], gap: mobileSpacing[6], paddingBottom: 40 },
  stack: { gap: mobileSpacing[3] },
  body: { ...mobileTypography.body },
  meta: { ...mobileTypography.caption },
});
