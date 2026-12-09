import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Linking, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  externalInspectionTasksSchema, type ExternalInspectionPolicy,
  type ExternalInspectionResponse, type ExternalInspectionTask,
  type ExternalInspectionVehicleIdentity, sameVehicleIdentities,
} from '@billingclerk/shared/external-inspection/contract';
import { inspectionProvider, providerStoreUrl } from '@billingclerk/shared/external-inspection/providers';
import { normalizeVin } from '@billingclerk/shared/p6/vehicle-contract';
import { FieldAction, FieldFormSheet, FieldTextInput, mobileTypography, mobileRadius, useMobilePalette } from '@/design';
import { apiRequest } from '@/lib/api';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { sameActor, currentActorScope, requireActorScope } from '@/lib/actor-scope';
import { captureExternalInspectionLocation } from './external-inspection-location';
import { externalInspectionPromptKey, externalInspectionPrompts } from './external-inspection-prompt';
import {
  enqueueExternalInspectionAttestation, readExternalInspectionOutbox,
  subscribeExternalInspectionOutbox,
  retryExternalInspectionOutbox, canCorrectExternalInspectionAnswer, newExternalInspectionRequestId,
} from './external-inspection-outbox';

export interface ExternalInspectionCardProps {
  loadId: string;
  cargoInspectionPolicy: ExternalInspectionPolicy;
  status: string;
  vehicleIds: string[];
  vehicleIdentities?: ExternalInspectionVehicleIdentity[];
  vehicles?: { id: string; rawVin: string | null }[];
  vin?: string | null;
  vehicleCount?: number;
  loadNumber?: string | null;
  latest?: ExternalInspectionTask['latest'];
  autoPrompt?: boolean;
}

export function ExternalInspectionCard({
  loadId, cargoInspectionPolicy: policy, status, vehicleIds, vehicleCount,
  vehicleIdentities: explicitIdentities, vehicles, vin,
  loadNumber, latest: suppliedLatest, autoPrompt = true,
}: ExternalInspectionCardProps) {
  const palette = useMobilePalette();
  const { authenticationKey, isDemo } = useApp();
  const { retryNow } = useOfflineSync();
  const queryClient = useQueryClient();
  const provider = inspectionProvider(policy.providerId);
  const [visible, setVisible] = useState(false);
  const [reason, setReason] = useState('');
  const [showReason, setShowReason] = useState(false);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const identities = explicitIdentities ?? (vehicles?.length ? vehicles.filter((vehicle) => vehicleIds.includes(vehicle.id)).map((vehicle) => ({ id: vehicle.id, vin: normalizeVin(vehicle.rawVin) }))
    : vehicleIds.length === 0 ? [{ id: loadId, vin: normalizeVin(vin) }] : []);
  const saving = useRef(false);
  const query = useQuery({
    queryKey: ['external-inspection-tasks', authenticationKey, loadId],
    enabled: !isDemo && authenticationKey !== null && status === 'Delivered' && suppliedLatest === undefined,
    queryFn: () => apiRequest(`/api/mobile/v1/external-inspections?loadId=${encodeURIComponent(loadId)}`, externalInspectionTasksSchema),
    retry: 1,
  });
  const actorScope = currentActorScope();
  const localQuery = useQuery({
    queryKey: ['external-inspection-outbox', authenticationKey, actorScope?.orgId, actorScope?.userId],
    enabled: !isDemo && authenticationKey !== null && actorScope !== null,
    queryFn: () => readExternalInspectionOutbox(actorScope ?? requireActorScope('Saved inspection answers')),
    retry: false,
  });
  useEffect(() => subscribeExternalInspectionOutbox(() => {
    void queryClient.invalidateQueries({ queryKey: ['external-inspection-outbox'] });
  }), [queryClient]);
  const local = localQuery.data?.entries.filter((entry) => entry.input.loadId === loadId && entry.status !== 'superseded').at(-1) ?? null;
  const loaded = isDemo || (localQuery.isSuccess &&
    (suppliedLatest !== undefined || query.isSuccess || query.isError));
  const serverLatest = suppliedLatest ?? query.data?.tasks[0]?.latest;
  const localMatches = local && local.input.providerId === policy.providerId &&
    local.input.policyVersion === policy.version && sameVehicleIdentities(local.input.vehicleIdentities, identities);
  const latestResponse = (localMatches ? local.input.response : null) ?? serverLatest?.response ?? null;
  const promptKey = externalInspectionPromptKey({ authenticationKey, loadId, policy, vehicleIdentities: identities });
  useEffect(() => {
    if (!autoPrompt || status !== 'Delivered' || !loaded || latestResponse) return;
    // Present after navigation/query updates commit. An abandoned mount must not
    // consume the prompt before a sheet was actually presented.
    const timer = setTimeout(() => {
      if (externalInspectionPrompts.claim(promptKey)) setVisible(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [autoPrompt, latestResponse, loaded, promptKey, status]);
  useEffect(() => {
    if (reasonError) AccessibilityInfo.announceForAccessibility(reasonError);
  }, [reasonError]);
  if (!provider) return null;

  async function openProvider() {
    try { await Linking.openURL(providerStoreUrl(policy.providerId, Platform.OS)); }
    catch { setNotice(`The ${provider?.name ?? 'inspection app'} listing could not open. Open the app from your phone, or ask dispatch for help.`); }
  }
  async function save(response: ExternalInspectionResponse) {
    if (saving.current) return;
    if (response === 'could_not' && !reason.trim()) {
      if (showReason) setReasonError('Add a short reason so dispatch can help with the inspection.');
      setShowReason(true);
      return;
    }
    saving.current = true; setBusy(true); setNotice(null);
    try {
      if (isDemo) { setVisible(false); setNotice('Demo answer recorded on this screen.'); return; }
      const scope = requireActorScope('Saved inspection answers');
      const occurredAt = new Date().toISOString();
      const location = await captureExternalInspectionLocation();
      if (!sameActor(scope, currentActorScope())) throw new Error('The signed-in workspace changed. Reopen this inspection question.');
      await enqueueExternalInspectionAttestation({
        requestId: newExternalInspectionRequestId(),
        loadId, providerId: policy.providerId, policyVersion: policy.version,
        response, reason: response === 'could_not' ? reason.trim() : null,
        occurredAt, location, vehicleIds, vehicleIdentities: identities,
      }, local && canCorrectExternalInspectionAnswer(local) ? local.input.requestId : undefined);
      setVisible(false); setShowReason(false); setReason(''); setReasonError(null);
      await queryClient.invalidateQueries({ queryKey: ['external-inspection-outbox'] });
      if (response === 'not_yet') await openProvider();
      if (authenticationKey) {
        await retryNow();
        await queryClient.invalidateQueries({ queryKey: ['external-inspection-tasks'] });
      }
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : 'The inspection answer could not be saved.'); }
    finally { saving.current = false; setBusy(false); }
  }
  const pending = local !== null && local.status !== 'done' && local.status !== 'superseded';
  const waitForSavedAnswer = pending && local !== null && !canCorrectExternalInspectionAnswer(local);
  const count = vehicleCount ?? vehicleIds.length;
  const question = `Did you complete and submit the pickup and delivery inspections for ${count === 1 ? 'this vehicle' : `all ${count} vehicles`} in ${provider.name}?`;
  const answered = latestResponse === 'submitted' ? 'Driver confirmed inspection submission'
    : latestResponse === 'could_not' ? 'Dispatch needs to review the inspection issue'
      : latestResponse === 'not_yet' ? 'Inspection submission is still pending' : 'Confirm the external inspections';
  return (
    <View style={[styles.card, { backgroundColor: palette.surface }]}>
      <Text accessibilityRole="header" style={[mobileTypography.sectionTitle, { color: palette.ink }]}>Inspections in {provider.name}</Text>
      {policy.externalReference ? <Text selectable style={[styles.body, { color: palette.muted }]}>Reference {policy.externalReference}</Text> : null}
      <Text style={[styles.body, { color: palette.muted }]}>Complete the vehicle inspections in the broker&apos;s app. Keep movement updates here.</Text>
      <FieldAction label={`Open ${provider.name} listing`} tone="secondary" onPress={() => { void openProvider(); }} />
      <Text style={[styles.meta, { color: palette.muted }]}>If the app is installed, choose Open on its store page.</Text>
      {status === 'Delivered' ? <>
        <Text style={[styles.body, { color: palette.ink }]}>{answered}</Text>
        {pending ? <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: palette.muted }]}>Saved on this phone · {local?.status === 'needs_attention' ? 'needs attention' : 'waiting to send'}</Text> : null}
        {local?.error ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.dangerInk }]}>{local.error}</Text> : null}
        {localQuery.error ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.dangerInk }]}>{localQuery.error.message}</Text> : null}
        {serverLatest?.reason ? <Text style={[styles.body, { color: palette.muted }]}>{serverLatest.reason}</Text> : null}
        <FieldAction label={latestResponse ? 'Review or correct answer' : 'Confirm inspections'} onPress={() => setVisible(true)} />
        {pending ? <FieldAction label="Retry sending answer" tone="secondary" disabled={busy} onPress={() => {
          void retryExternalInspectionOutbox().then(async () => {
            if (authenticationKey) await retryNow();
          }).catch((cause: unknown) => setNotice(cause instanceof Error ? cause.message : 'Retry failed.'));
        }} /> : null}
        <Text style={[styles.meta, { color: palette.muted }]}>Your answer tells dispatch what you submitted. Broker documents are reviewed separately.</Text>
      </> : null}
      {notice ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.dangerInk }]}>{notice}</Text> : null}
      <FieldFormSheet visible={visible} onClose={() => { if (!busy) setVisible(false); }} title="Confirm inspections" subtitle={loadNumber ? `Load ${loadNumber} · ${provider.name}` : provider.name}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheet}>
          <Text style={[mobileTypography.sectionTitle, { color: palette.ink }]}>{question}</Text>
          {local && canCorrectExternalInspectionAnswer(local) ? <Text style={[styles.body, { color: palette.muted }]}>The server rejected your earlier answer. Saving a new answer replaces it for sending and keeps the original on this phone.</Text> : null}
          {waitForSavedAnswer ? <Text style={[styles.body, { color: palette.muted }]}>Your saved answer must finish sending before you can submit a correction. Close this question and use Retry sending answer.</Text> : null}
          {showReason ? <FieldTextInput autoFocus label="What prevented submission?" value={reason}
            error={reasonError ?? undefined} onChangeText={(value) => { setReason(value); setReasonError(null); }} multiline maxLength={1000} editable={!busy} /> : null}
          <FieldAction label={busy ? 'Saving answer…' : 'Yes, submitted'} disabled={busy || waitForSavedAnswer} onPress={() => { void save('submitted'); }} />
          <FieldAction label={`Not yet — open ${provider.name}`} tone="secondary" disabled={busy || waitForSavedAnswer} onPress={() => { void save('not_yet'); }} />
          <FieldAction label={showReason ? 'Send issue to dispatch' : "Couldn't complete"} tone="secondary" disabled={busy || waitForSavedAnswer} onPress={() => { void save('could_not'); }} />
          {notice ? <Text accessibilityRole="alert" style={[styles.body, { color: palette.dangerInk }]}>{notice}</Text> : null}
          <Text style={[styles.meta, { color: palette.muted }]}>Closing this question leaves it in your inspection follow-up list.</Text>
        </ScrollView>
      </FieldFormSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: mobileRadius.card, padding: 18, gap: 12 },
  body: { fontSize: 15, lineHeight: 22 }, meta: { fontSize: 13, lineHeight: 19 },
  sheet: { gap: 18, paddingBottom: 40 },
});
