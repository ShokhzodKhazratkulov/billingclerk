import { useEffect, useId, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Stack, useNavigation, useRoute, useRouter } from 'expo-router';
import { usePreventRemove, usePreventRemoveContext } from 'expo-router/react-navigation';
import { canCreateDispatchLoad, canUpdateDispatchLoad } from '@billingclerk/shared/dispatch-week-signals';
import { formatUSD } from '@billingclerk/shared/money';
import { FieldAction, FieldAlert, FieldScreen, mobileLayout, mobileTypography, useMobilePalette } from '@/design';
import { LoadEditorFields } from '@/components/load-editor-fields';
import { useApp } from '@/providers/app-provider';
import { loadRoute } from '@/navigation/routes';
import {
  buildLoadEditorWrite, editorHasChanges, loadEditorDefaults,
  type LoadEditorErrors, type LoadEditorRecord, type LoadEditorResponse, type LoadEditorValues,
} from '@/lib/load-editor-contract';
import { useEditorCustomers, useLoadEditor, useLoadEditorMutations } from '@/lib/load-editor';

export function LoadEditorScreen({ loadId }: { loadId?: string }) {
  const { profile, authenticationKey, isDemo, isReady } = useApp();
  const palette = useMobilePalette();
  const sessionId = useId();
  const allowed = loadId ? canUpdateDispatchLoad(profile.role) : canCreateDispatchLoad(profile.role);
  const scope = `${authenticationKey ?? profile.id}:${profile.organizationId}`;
  const query = useLoadEditor(`${scope}:${sessionId}`, loadId, isReady && !isDemo && allowed);
  const title = loadId ? 'Edit load' : 'New load';
  return (
    <>
      <Stack.Screen options={{ title }} />
      {!isReady || (allowed && !isDemo && query.isPending) ? (
        <View style={[styles.loading, { backgroundColor: palette.canvas }]}><ActivityIndicator color={palette.action} /></View>
      ) : !allowed || isDemo ? (
        <FieldScreen contentContainerStyle={styles.content}>
          <FieldAlert title={isDemo ? 'Live workspace required' : 'Load editing unavailable'} detail={isDemo ? 'Switch to your live workspace to create or edit loads.' : 'Your current workspace role does not allow this action.'} />
        </FieldScreen>
      ) : !query.data ? (
        <FieldScreen contentContainerStyle={styles.content}>
          <FieldAlert title="Could not open the editor" detail={errorMessage(query.error)} />
          <FieldAction label="Retry" onPress={() => { void query.refetch(); }} />
        </FieldScreen>
      ) : (
        <LoadEditorForm key={`${scope}:${loadId ?? 'new'}`} initial={query.data.load} initialCustomers={query.data.customers} scope={scope} />
      )}
    </>
  );
}

function LoadEditorForm({ initial: initialValue, initialCustomers, scope }: {
  initial: LoadEditorRecord | null;
  initialCustomers: LoadEditorResponse['customers'];
  scope: string;
}) {
  const { drivers, driversLoading, driversUnavailable, profile } = useApp();
  const { fontScale } = useWindowDimensions();
  const palette = useMobilePalette();
  const router = useRouter();
  const navigation = useNavigation();
  const { key: routeKey } = useRoute();
  const { preventedRoutes } = usePreventRemoveContext();
  const didNavigate = useRef(false);
  // This is an explicit editing draft, keyed by actor + organization + load.
  // Refetches update choices but never overwrite the operator's typed values.
  const [initial] = useState(initialValue);
  const [values, setValues] = useState(() => loadEditorDefaults(initialValue));
  const [errors, setErrors] = useState<LoadEditorErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [referenceLocked, setReferenceLocked] = useState(false);
  const [existingLoad, setExistingLoad] = useState<LoadEditorRecord | null>(null);
  const [showExisting, setShowExisting] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [customerSearch, setCustomerSearch] = useState(values.customerName);
  const mutations = useLoadEditorMutations({ userId: profile.id, orgId: profile.organizationId }, () => setReferenceLocked(true));
  const submitting = useRef(false);
  const pending = mutations.create.isPending || mutations.update.isPending;
  const dirty = editorHasChanges(values, initial);
  const customers = useEditorCustomers(scope, customerSearch, true);
  useEffect(() => {
    const timer = setTimeout(() => setCustomerSearch(values.customerName.trim()), 250);
    return () => clearTimeout(timer);
  }, [values.customerName]);
  usePreventRemove(!savedId && (dirty || pending || referenceLocked), ({ data }) => {
    if (submitting.current) {
      Alert.alert('Saving load', 'Wait for the save result before leaving this form.');
      return;
    }
    Alert.alert('Leave this form?', referenceLocked
      ? `The save for ${values.loadNumber} may need checking. Your unsaved form values will be discarded. Check this reference before creating another load.`
      : 'Your unsaved changes will be discarded.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Leave form', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ]);
  });

  const removalPrevented = preventedRoutes[routeKey]?.preventRemove === true;
  useEffect(() => {
    // The native stack receives prevention through a separate context commit.
    // Wait for that commit before removing the editor, avoiding a header update
    // on an already detached Android screen. No timer guesses the lifecycle.
    if (!savedId || removalPrevented || didNavigate.current) return;
    didNavigate.current = true;
    if (initial) router.dismissTo(loadRoute(savedId));
    else router.replace(loadRoute(savedId));
  }, [initial, removalPrevented, router, savedId]);

  function change<K extends keyof LoadEditorValues>(key: K, value: LoadEditorValues[K]) {
    if (submitting.current) return;
    if (key === 'loadNumber') {
      if (referenceLocked) return;
      setExistingLoad(null);
      setShowExisting(false);
    }
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  async function submit() {
    if (submitting.current) return;
    const result = buildLoadEditorWrite(values, initial);
    if (!result.ok) {
      setErrors(result.errors);
      setFailure('Check the highlighted fields before saving.');
      // Save sits below a long form. A native alert makes the concrete errors
      // visible and moves accessibility focus without guessing a scroll offset.
      Alert.alert('Check load details', Object.values(result.errors).filter(Boolean).join('\n'));
      return;
    }
    if (initial && Object.keys(result.body).length === 1) return;
    submitting.current = true;
    setFailure(null);
    setErrors({});
    setExistingLoad(null);
    setShowExisting(false);
    let confirmedSaved = false;
    try {
      if (initial) {
        const updated = await mutations.update.mutateAsync(result.body);
        confirmedSaved = true;
        setSavedId(updated.id);
      } else {
        const created = await mutations.create.mutateAsync(result.body);
        if (created.kind === 'existing') setExistingLoad(created.load);
        else {
          confirmedSaved = true;
          setSavedId(created.id);
        }
      }
    } catch (error) {
      const message = errorMessage(error);
      setFailure(message);
      Alert.alert('Load was not confirmed saved', message);
    } finally {
      // A confirmed form stays locked until navigation removes it.
      submitting.current = confirmedSaved;
    }
  }

  return (
    // iOS retains stale text measurements after a live Dynamic Type change.
    // Remount presentation only; the controlled draft and save state stay here.
    <FieldScreen key={Platform.OS === 'ios' ? fontScale : 'form'} contentContainerStyle={styles.content}>
      <Text style={[styles.intro, { color: palette.muted }]}>
        {initial ? 'Save only the details you change. Assignment and payment restrictions are checked when you save.' : 'Enter the load details and a unique reference. A live connection is required to save.'}
      </Text>
      {failure ? <FieldAlert tone="danger" title="Load was not confirmed saved" detail={failure} /> : null}
      {Object.values(errors).filter(Boolean).length ? <Text accessibilityRole="alert" style={[styles.intro, { color: palette.danger }]}>{Object.values(errors).filter(Boolean).join('\n')}</Text> : null}
      {existingLoad ? (
        <View style={styles.recovery}>
          <FieldAlert title="A load with this reference exists" detail={`${existingLoad.loadNumber}: ${existingLoad.customerName}, ${existingLoad.origin} → ${existingLoad.destination}. Review this load before creating another.`} />
          <FieldAction label={showExisting ? 'Hide existing details' : 'Review existing load'} tone="secondary" onPress={() => setShowExisting((visible) => !visible)} />
          {showExisting ? (
            <Text selectable style={[styles.intro, { color: palette.ink }]}>
              {[
                `Reference: ${existingLoad.loadNumber ?? 'Not recorded'}`,
                `Status: ${existingLoad.status}`,
                `Customer: ${existingLoad.customerName}`,
                `Pickup: ${existingLoad.origin}${existingLoad.originAddress ? `, ${existingLoad.originAddress}` : ''}`,
                `Delivery: ${existingLoad.destination}${existingLoad.destinationAddress ? `, ${existingLoad.destinationAddress}` : ''}`,
                `Pickup date: ${existingLoad.pickupDate ?? 'Not recorded'}`,
                `Delivery date: ${existingLoad.deliveryDate ?? 'Not recorded'}`,
                `Driver: ${existingLoad.driver?.name ?? 'Unassigned'}`,
                `Gross rate: ${existingLoad.financials ? formatUSD(existingLoad.financials.grossRateCents) : 'Not recorded'}`,
                `Driver pay: ${existingLoad.financials ? formatUSD(existingLoad.financials.driverPayCents) : 'Not recorded'}`,
                ...existingLoad.assignedVehicles.map((vehicle, index) => `Vehicle ${index + 1}: ${vehicle.vehicleInfo ?? 'Vehicle'} · ${vehicle.rawVin ?? 'VIN not recorded'}`),
              ].join('\n')}
            </Text>
          ) : null}
        </View>
      ) : null}
      <LoadEditorFields
        values={values}
        errors={errors}
        initial={initial}
        customers={customers.data?.customers ?? initialCustomers}
        customersLoading={customers.isFetching}
        customersUnavailable={customers.isError}
        drivers={drivers}
        driversLoading={driversLoading}
        driversUnavailable={driversUnavailable || (!['owner', 'admin', 'dispatcher'].includes(profile.role) && drivers.length === 0)}
        disabled={pending || Boolean(savedId)}
        referenceLocked={referenceLocked}
        onChange={change}
      />
      {!initial && referenceLocked && !existingLoad ? <Text style={[styles.intro, { color: palette.muted }]}>The next attempt checks this exact reference before saving. Keep the reference unchanged if the response was interrupted.</Text> : null}
      <FieldAction
        disabled={pending || Boolean(savedId) || Boolean(existingLoad) || (Boolean(initial) && !dirty)}
        label={savedId ? 'Saved' : pending ? 'Saving…' : initial ? 'Save changes' : referenceLocked ? 'Check reference and retry' : 'Create load'}
        onPress={() => { void submit(); }}
      />
    </FieldScreen>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'A live connection is required. Try again when the connection is available.';
}

const styles = StyleSheet.create({
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { gap: 16, padding: mobileLayout.screenGutter, paddingBottom: mobileLayout.bottomClearance },
  intro: { ...mobileTypography.meta },
  recovery: { gap: 12 },
});
