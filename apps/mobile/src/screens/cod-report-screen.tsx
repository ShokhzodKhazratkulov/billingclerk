import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { collectionOutcomeError, COLLECTION_INSTRUMENTS, type CollectionInstrument } from '@billingclerk/shared/collection-method';
import { parseAppliedCents } from '@billingclerk/shared/cod-outcome';
import {
  FieldAction,
  FieldAlert,
  FieldScreen,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { ChoiceChipGroup, FieldTextInput } from '@/design/form-components';
import { cents, formatDateUTC, formatMoneyExact } from '@/domain/format';
import { codPromptForRoute, collectionPromptConflict, tripCodPrompt } from '@/domain/trip-cod';
import type { InspectionTripScope } from '@/inspection/store-types';
import {
  codPromptQueryKey,
  fetchCodPrompt,
  moneyWriteFailureMessage,
} from '@/lib/finance';
import type { CodOutcomeValue } from '@/lib/schemas';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import type { CodReportIntentPayload } from '@/offline/driver-outbox-types';
import { codExistingStatusLabel, codExistingStatusTone } from './cod-report-contract';

interface CodDraft {
  amountText: string;
  outcome: CodOutcomeValue;
  note: string;
  instrument: CollectionInstrument | null;
  reference: string;
}

const OUTCOME_OPTIONS: readonly { value: CodOutcomeValue; label: string }[] = [
  { value: 'full', label: 'Collected in full' },
  { value: 'partial', label: 'Partially collected' },
  { value: 'none', label: 'Not collected' },
  { value: 'office', label: 'Collected by office' },
  { value: 'other', label: 'Other…' },
];

/** Today as a day-grain UTC string, matching how the server stores the day. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * What the driver is told about a report that is written but not yet delivered.
 *
 * The app's existing vocabulary, not a new one: "Saved on this <device>" is
 * the sentence every other durable surface in this app uses for exactly this
 * state, and the difference between it and "The office has your COD report" is
 * the difference between a fact and a claim the phone cannot support.
 */
const COD_QUEUE_COPY = {
  queued: `Saved on this ${platformDeviceName} — not sent yet`,
  syncing: 'Sending to the office…',
  needsAttention: 'The office refused this report — open Today to see why',
} as const;

/**
 * The driver's COD field report.
 *
 * This records what the driver actually collected at the stop. It is EVIDENCE
 * for the office's settlement review — filing it never edits a settlement line
 * or moves money. The authoritative COD recovery stays on web, under the Draft
 * row lock and version check.
 */
export function CodReportScreen({
  loadId,
  routeScope = null,
  routeScopeInvalid = false,
}: {
  loadId: string;
  routeScope?: InspectionTripScope | null;
  routeScopeInvalid?: boolean;
}) {
  const colors = useMobilePalette();
  const queryClient = useQueryClient();
  const { authenticationKey, getTrip, isDemo, profile } = useApp();
  const { loadIntents, queueCodReport, queueTripExecution } = useOfflineSync();
  const trip = routeScope ? getTrip(routeScope.tripId) : null;
  const snapshotPrompt = useMemo(
    () =>
      trip && routeScope
        ? tripCodPrompt(
            trip,
            loadId,
            routeScope,
            profile.capabilities.includes('cod.report') ||
              profile.capabilities.includes('money.manage'),
            profile.driverId,
          )
        : null,
    [loadId, profile.capabilities, profile.driverId, routeScope, trip]
  );

  const query = useQuery({
    queryKey: codPromptQueryKey(authenticationKey, loadId),
    queryFn: () => fetchCodPrompt(loadId),
    enabled:
      !isDemo &&
      routeScope === null &&
      !routeScopeInvalid &&
      authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);
  const prompt = codPromptForRoute({
    routeScopePresent: routeScope !== null,
    routeScopeInvalid,
    snapshotPrompt,
    genericPrompt: query.data?.prompt ?? null,
  });
  const reportConflict = prompt ? collectionPromptConflict(prompt, profile.driverId, routeScope) : null;

  /**
   * The report this phone is still holding for this load, if any.
   *
   * The idempotency key used to live in this screen's state, rotated on
   * success. It is the OUTBOX's now — minted once per intent, kept across every
   * retry, retired only when the intent settles. Which is what makes the report
   * survive the process at all: a key held in `useState` dies with the screen,
   * and the amount it was protecting died with it.
   */
  const queued = useMemo(
    () =>
      (loadIntents[loadId] ?? []).find(
        (intent) =>
          intent.payload.kind === 'cod-report' &&
          (intent.payload.value.collectionStage ?? 'Delivery') === (prompt?.collectionStage ?? 'Delivery') &&
          intent.supersededAt === null &&
          intent.status !== 'done' &&
          (routeScope
            ? intent.payload.value.tripScope?.tripId === routeScope.tripId &&
              intent.payload.value.tripScope.stopId === routeScope.stopId &&
              intent.payload.value.tripScope.movementId === routeScope.movementId
            : intent.payload.value.tripScope === null)
      ) ?? null,
    [loadIntents, loadId, routeScope, prompt?.collectionStage]
  );
  const queuedReport =
    queued?.payload.kind === 'cod-report' ? queued.payload.value : null;

  // What the form should start from: an existing report is being AMENDED, a
  // fresh one prefills the full collectible amount. DERIVED, not copied into
  // state by an effect — the effect version wrote state during the render that
  // first saw the data, so the seeded values could not appear on that same
  // paint, and a background refetch overwrote whatever the driver had typed.
  //
  // A QUEUED report outranks the server's, and that ordering is what preserves
  // the amend semantics now that filing no longer waits on the network. Reading
  // the server first would snap the form back to the old amount the instant the
  // driver's own correction was saved, because the server has not heard it yet.
  const seeded = useMemo<CodDraft>(() => {
    if (queuedReport) {
      return {
        amountText: (queuedReport.amountCents / 100).toFixed(2),
        outcome: queuedReport.outcome as CodOutcomeValue,
        note: queuedReport.note ?? '',
        instrument: queuedReport.paymentInstrument ?? null, reference: queuedReport.paymentReference ?? '',
      };
    }
    if (!prompt) return { amountText: '', outcome: 'full', note: '', instrument: null, reference: '' };
    if (prompt.existing) {
      return {
        amountText: (prompt.existing.amountCents / 100).toFixed(2),
        outcome: prompt.existing.outcome,
        note: prompt.existing.note ?? '',
        instrument: COLLECTION_INSTRUMENTS.find((value) => value === prompt.existing?.paymentInstrument) ?? null, reference: prompt.existing.paymentReference ?? '',
      };
    }
    return {
      amountText: prompt.maxCollectibleCents == null ? '' : (prompt.maxCollectibleCents / 100).toFixed(2),
      outcome: 'full',
      note: '',
      instrument: COLLECTION_INSTRUMENTS.find((value) => value === prompt.acceptedInstrument) ?? null, reference: '',
    };
  }, [prompt, queuedReport]);

  // Null until the driver edits anything; their input wins from then on.
  const [draft, setDraft] = useState<CodDraft | null>(null);
  const form = draft ?? seeded;
  const { amountText, outcome, note, instrument, reference } = form;
  const stage = prompt?.collectionStage ?? "Delivery";
  const editForm = (patch: Partial<CodDraft>) => setDraft({ ...form, ...patch });

  const parsedCents = parseAppliedCents(amountText);
  const amountValid = Number.isInteger(parsedCents);
  const overCeiling =
    amountValid && prompt?.maxCollectibleCents != null ? parsedCents > prompt.maxCollectibleCents : false;
  const needsDetail = (outcome === 'other' || (parsedCents > 0 && !!prompt?.acceptedInstrument && instrument !== prompt.acceptedInstrument)) && note.trim().length < 3;
  const outcomeError = prompt?.maxCollectibleCents == null ? "The office must confirm the collection amount." : collectionOutcomeError(outcome, parsedCents, prompt.maxCollectibleCents);
  const canSubmit = !!prompt?.canReport && !reportConflict && amountValid && !overCeiling && !needsDetail && !outcomeError && (parsedCents === 0 || instrument !== null);

  const report = useMutation({
    mutationFn: async () => {
      if (reportConflict) throw new Error(reportConflict);
      // C-5 at the durable edge. `parseAppliedCents` is the shared money
      // authority and `amountValid` already gates the button on it, but the
      // value is re-checked inside `queueCodReport` rather than trusted,
      // because it is about to be MADE DURABLE and everything downstream — the
      // retry, the server's ledger, the office's settlement review — treats
      // what is stored here as already validated. It throws on a non-integer;
      // a `|| 0` would durably record "collected nothing".
      const payload: Omit<CodReportIntentPayload, 'tripScope'> = {
        amountCents: parsedCents,
        collectionStage: stage,
        expectedDueCents: prompt?.maxCollectibleCents ?? undefined,
        paymentInstrument: instrument ?? undefined,
        paymentReference: reference.trim() || undefined,
        collectedAt: new Date().toISOString(),
        outcome,
        collectedOn: todayUtc(),
        note: note.trim() ? note.trim() : null,
      };
      await queueCodReport(loadId, payload, routeScope);
      if (!routeScope || !trip) return { tripQueueError: null };
      try {
        await queueTripExecution({
          tripId: routeScope.tripId,
          loadId,
          movementId: routeScope.movementId,
          command: stage === 'Pickup' ? 'pickup_movement' : 'deliver_movement',
          snapshotVersion: trip.version,
        });
        return { tripQueueError: null };
      } catch (cause) {
        return {
          tripQueueError:
            cause instanceof Error
              ? cause.message
              : 'Return to the stop and try the delivery action again.',
        };
      }
    },
    onSuccess: ({ tripQueueError }) => {
      // Drop the local draft so the form re-derives — from the QUEUED report
      // while it is still on this phone, and from the server's own row once it
      // lands. The two-source `seeded` above is what makes that safe.
      setDraft(null);
      if (tripQueueError) {
        Alert.alert(
          `Collection saved on this ${platformDeviceName}`,
          `The stop action could not be queued. ${tripQueueError}`
        );
      }
    },
    onError: (error: Error) => {
      Alert.alert('Report not saved', moneyWriteFailureMessage(error));
    },
    // C-4, unchanged in spirit and moved in mechanism. The prompt, the load's
    // finance detail and the finance summary all still have to go stale — but
    // the moment that matters is when the SERVER takes the report, not when the
    // driver taps Send, and that moment now happens in the drain. Those three
    // invalidations live in `offline-sync-provider`, gated on a completed
    // intent. Firing them here would refetch a prompt that cannot yet know
    // about the report and paint the pre-report state over the driver's work.
    //
    // The prompt alone is still invalidated here, because a report filed while
    // ONLINE drains within the same second and the driver is looking at this
    // screen when it does.
    //
    // Settled-not-success survives and is stronger than before: a report whose
    // RESPONSE was lost is now retried by the outbox under the same requestId,
    // so the row is reconciled rather than merely refetched.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: codPromptQueryKey(authenticationKey, loadId),
      });
    },
  });

  /** The honest line about where this report actually is. */
  const queueLine = queued
    ? queued.status === 'syncing'
      ? COD_QUEUE_COPY.syncing
      : queued.status === 'needs_attention' || queued.status === 'blocked'
        ? COD_QUEUE_COPY.needsAttention
        : COD_QUEUE_COPY.queued
    : null;

  return (
    <FieldScreen
      contentContainerStyle={styles.content}
      refreshControl={
        !isDemo ? (
          <RefreshControl
            refreshing={pull.refreshing}
            tintColor={colors.action}
            onRefresh={pull.onRefresh}
          />
        ) : undefined
      }>
      {routeScopeInvalid ? (
        <FieldAlert
          detail="Return to the Trip stop and open this collection again."
          title="Collection link incomplete"
          tone="warning"
        />
      ) : routeScope && !snapshotPrompt && !query.data?.prompt ? (
        <FieldAlert
          detail="This link does not match the current Trip movement. Return to the stop and try again."
          title="Collection stop unavailable"
          tone="warning"
        />
      ) : isDemo ? (
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          Collection reporting is unavailable in demo mode.
        </Text>
      ) : query.isPending && !prompt ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading collection detail…
          </Text>
        </View>
      ) : query.isError && !prompt ? (
        <View style={styles.section}>
          <FieldAlert detail="The collection detail could not be loaded." title="Collection unavailable" tone="danger" />
          <FieldAction label="Retry" onPress={() => void query.refetch()} />
        </View>
      ) : prompt && !prompt.isCod ? (
        <View style={styles.section}>
          <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.cardTitle, { color: colors.ink }]}>
            This load has no driver collection
          </Text>
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            There is no cash to report on {prompt.loadNumber ?? 'this load'}.
          </Text>
        </View>
      ) : prompt && reportConflict ? (
        <View style={styles.section}>
          <FieldAlert detail={reportConflict} title="Collection needs dispatch" tone="warning" />
          {prompt.existing ? (
            <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
              Existing report: {formatMoneyExact(cents(prompt.existing.amountCents))} on{' '}
              {formatDateUTC(prompt.existing.collectedOn)}. The office retains this report.
            </Text>
          ) : null}
        </View>
      ) : prompt ? (
        <>
          <View style={styles.hero}>
            <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.overline, { color: colors.faint }]}>
              {prompt.payer ?? prompt.customerName ?? 'Payer unconfirmed'}
            </Text>
            <Text
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.4}
              numberOfLines={1}
              style={[mobileTypography.heroValue, { color: colors.ink }]}>
              {prompt.maxCollectibleCents == null ? 'Amount unconfirmed' : formatMoneyExact(cents(prompt.maxCollectibleCents))}
            </Text>
            <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
              Collect at {stage.toLowerCase()} on {prompt.loadNumber ?? 'this load'}. {prompt.acceptedInstrument ? `Accepted: ${prompt.acceptedInstrument.replaceAll("_", " ")}.` : "Confirm the accepted instrument with the office."}
            </Text>
          </View>

          {queueLine ? (
            <View style={styles.section}>
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.ink }]}>
                {queueLine}
              </Text>
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                {formatMoneyExact(cents(queuedReport?.amountCents ?? 0))} is saved on this{' '}
                {platformDeviceName} and sends by itself. You can keep editing it.
              </Text>
            </View>
          ) : null}

          {prompt.existing ? (
            <View style={styles.section}>
              <View style={styles.existingTitleRow}>
                <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.ink }]}>
                  Already reported
                </Text>
                <StatusIndicator
                  label={codExistingStatusLabel(prompt.existing.acknowledged)}
                  tone={codExistingStatusTone(prompt.existing.acknowledged)}
                />
              </View>
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                {formatMoneyExact(cents(prompt.existing.amountCents))} on{' '}
                {formatDateUTC(prompt.existing.collectedOn)}
              </Text>
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                Filing again replaces this report.
              </Text>
            </View>
          ) : null}

          <View style={styles.section}>
            <FieldTextInput
              label="Amount collected"
              keyboardType="decimal-pad"
              value={amountText}
              onChangeText={(value) => editForm({ amountText: value })}
              editable={prompt.canReport}
              error={
                amountText.length > 0 && !amountValid
                  ? 'Enter an amount like 1500.00'
                  : overCeiling
                    ? `Cannot exceed ${prompt.maxCollectibleCents == null ? 'Amount unconfirmed' : formatMoneyExact(cents(prompt.maxCollectibleCents))}`
                    : outcomeError ?? undefined
              }
              hint="Enter 0 if you collected nothing."
            />
            <ChoiceChipGroup
              label="Outcome"
              multiple={false}
              options={OUTCOME_OPTIONS}
              values={[outcome]}
              onChange={(next) => {
                if (next[0]) editForm({ outcome: next[0], amountText: ['none', 'office'].includes(next[0]) ? '0.00' : next[0] === 'full' && prompt.maxCollectibleCents != null ? (prompt.maxCollectibleCents / 100).toFixed(2) : amountText });
              }}
            />
            <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.ink }]}>
              Received as
            </Text>
            <ChoiceChipGroup label="Received as" multiple={false} options={COLLECTION_INSTRUMENTS.map((value) => ({ value, label: ({ cash: "Cash", cashiers_check: "Cashier’s check", check: "Check", other: "Other" })[value] }))} values={instrument ? [instrument] : []} onChange={(next) => editForm({ instrument: next[0] ?? null })} />
            {parsedCents > 0 && !instrument ? (
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.dangerInk }]}>
                Required: choose how you received the collection before sending.
              </Text>
            ) : null}
            <FieldTextInput label="Receipt or check reference" value={reference} onChangeText={(value) => editForm({ reference: value })} editable={prompt.canReport} maxLength={200} />
            <FieldTextInput
              label="Note"
              multiline
              value={note}
              onChangeText={(value) => editForm({ note: value })}
              editable={prompt.canReport}
              error={needsDetail ? 'Describe what happened.' : undefined}
              hint={
                outcome === 'other'
                  ? 'Required for “Other”.'
                  : prompt.acceptedInstrument && instrument !== prompt.acceptedInstrument ? 'Explain any change from the accepted instrument.' : 'Optional detail for the office.'
              }
            />
          </View>

          <View style={styles.section}>
            {prompt.canReport ? (
              <>
                <FieldAction
                  disabled={!canSubmit || report.isPending}
                  haptic="confirmation"
                  label={
                    report.isPending
                      ? 'Saving…'
                      : prompt.existing || queued
                        ? 'Replace report'
                        : 'Send report'
                  }
                  onPress={() => report.mutate()}
                  tone="primary"
                />
                <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                  Tells the office what you collected. It does not change your settlement — they review it first.
                </Text>
              </>
            ) : (
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                You cannot report collection on this load.
              </Text>
            )}
          </View>
        </>
      ) : null}
    </FieldScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
  },
  section: { gap: mobileSpacing[3] },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  hero: { gap: mobileSpacing[2] },
  existingTitleRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
});
