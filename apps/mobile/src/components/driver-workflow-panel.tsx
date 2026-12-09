import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import {
  ChoiceChipGroup,
  FieldAction,
  FieldFormSheet,
  FieldPressable,
  FieldTextInput,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type {
  DriverWorkflowCommand,
  InspectionPhase,
  MobileLoad,
  MobileVehicle,
} from '@/domain/types';
import { VehicleManifest } from '@/components/vehicle-manifest';
import { VinCaptureSheet } from '@/components/vin-capture-sheet';
import { panelSyncBanner } from '@/components/driver-workflow-panel-contract';
import { inspectionProgress } from '@/domain/vehicle-progress';
import type { WorkflowCommandOptions } from '@/lib/workflow';
import { conditionClaimSentence } from '@/inspection/condition-claim';
import {
  conditionSummaryForLoad,
  type ConditionSummary,
} from '@/inspection/repository';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { retryFeedbackLine, type RetryPhase } from '@/screens/today-next-stop-contract';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  effectiveWorkflowState,
  locallyReportedVehicles,
} from '@/offline/driver-outbox-contract';
import {
  nextWorkflowCommand,
  WORKFLOW_ACTION_LABELS,
} from '@billingclerk/shared/mobile/workflow-contract';

/** Why a car is not at the stop. Structured so dispatch reads a reason rather
 *  than parsing a driver's free text, and so no typing is required in the rain. */
const MISSING_REASONS = [
  'Not at this facility',
  'Already released to someone else',
  'Facility cannot locate it',
  'Other',
] as const;

export function DriverWorkflowPanel({
  load,
  onCommand,
  onOpenInspection,
  onReportVehicleMissing,
  working,
}: {
  load: MobileLoad;
  onCommand: (
    command: DriverWorkflowCommand,
    options?: WorkflowCommandOptions
  ) => Promise<void>;
  onOpenInspection: (phase: 'Pickup' | 'Delivery', vehicleId?: string) => void;
  onReportVehicleMissing: (vehicleId: string, summary: string) => Promise<void>;
  working: boolean;
}) {
  const palette = useMobilePalette();
  const { loadIntents, loadSummaries, retryNow } = useOfflineSync();
  const [vinSheetVisible, setVinSheetVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missingVehicle, setMissingVehicle] = useState<MobileVehicle | null>(null);
  const [missingReason, setMissingReason] = useState<string>(MISSING_REASONS[0]);
  const [missingNote, setMissingNote] = useState('');
  const [reporting, setReporting] = useState(false);
  const [retryPhase, setRetryPhase] = useState<RetryPhase>('idle');
  const intents = loadIntents[load.id] ?? [];
  /**
   * The command this panel offers, with the phone's own queue counted.
   *
   * The SERVER's `nextCommand` stays the base, and the comment below explains
   * why that fallback matters. It is overridden only when this device is
   * actually holding an advancing intent for this load — which is precisely the
   * case the server cannot know about, because the request has not reached it.
   * Without the override, a driver who tapped Arrived offline would be shown
   * "Mark pickup arrival" again, and every further tap would be swallowed by the
   * outbox's own dedupe: a button that looks live and does nothing.
   */
  // Derived from the same intents the merged view reads — one source, so a row
  // cannot say "reported" while the button says the report already went.
  const locallyReported = locallyReportedVehicles(intents);
  const queuedState = effectiveWorkflowState(load.workflow.state, intents, load.cargoInspectionPolicy ? "external" : "native");
  const holdingIntent = queuedState !== load.workflow.state;
  const command = holdingIntent
    ? nextWorkflowCommand(queuedState, load.cargoInspectionPolicy ? "external" : "native")
    : load.workflow.nextCommand;
  const complete = command === null;
  /**
   * The words on the button, from the same authority as the command.
   *
   * The server's `nextActionLabel` is kept whenever the server's command is,
   * so an older binary still quotes the server rather than inventing copy. Once
   * the queue has moved us past it that label names a step already taken, and
   * the shared table — which the server derives its own label from — is the only
   * honest source left.
   */
  const actionLabel = holdingIntent
    ? command
      ? WORKFLOW_ACTION_LABELS[command]
      : 'Load complete'
    : load.workflow.nextActionLabel;
  const offline = loadSummaries[load.id];
  /**
   * Non-null only when the SERVER's `nextCommand` says an inspection is owed.
   *
   * That is not dead code even though `VinVerified` and `DeliveryArrived` now
   * redirect to the Stop Workspace: the redirect reads the cached
   * `workflow.state` and this reads the server's derived command, so a load
   * whose two halves disagree — a stale snapshot, or a server that moved on —
   * lands here with the manifest as its only way forward. Deleting the manifest
   * because the happy path no longer reaches it would remove the fallback for
   * exactly the case that needs one.
   */
  const inspectionPhase: InspectionPhase | null =
    command === 'confirm-pickup-inspection'
      ? 'Pickup'
      : command === 'confirm-delivery-inspection'
        ? 'Delivery'
        : null;
  // Only worth saying on a manifest that actually has more than one vehicle.
  const progress =
    inspectionPhase && load.vehicles.length > 1
      ? inspectionProgress(load, inspectionPhase)
      : null;
  // The condition claim, on the other hand, is said for EVERY load. One car and
  // nine cars use the same surfaces, and the one-car driver signs the same
  // assertion about the vehicle's condition.
  //
  // Whether a vehicle counts as INSPECTED is the server's answer, read through
  // inspectionProgress — never "a durable session exists", which is true after
  // the first photo and would let this line claim a clean vehicle at 1 of 8.
  // Released vehicles leave the denominator: they are not evidence anyone owes.
  const coverageProgress = inspectionPhase ? inspectionProgress(load, inspectionPhase) : null;
  const [conditions, setConditions] = useState<ConditionSummary | null>(null);
  // `offline` is the invalidation channel, not decoration: every mark mutation
  // mints or retires a command, which makes the provider hand back a new
  // loadSummaries object. Removing it from the deps freezes this claim.
  useEffect(() => {
    let active = true;
    if (!inspectionPhase) return () => undefined;
    // Scoped to the CURRENT manifest, so a session left behind by a vehicle
    // dispatch has swapped out cannot contribute marks or satisfy a count.
    void conditionSummaryForLoad(
      load.id,
      inspectionPhase,
      load.vehicles.map((vehicle) => vehicle.id)
    ).then((summary) => {
      if (active) setConditions(summary);
    });
    return () => {
      active = false;
    };
  }, [inspectionPhase, load.id, load.vehicles, offline]);

  // WHAT THE BANNER SAYS is decided in `driver-workflow-panel-contract.ts`,
  // not here. A refusal is as alarming as a dead command, more so because the
  // driver may be the one who has to clear it, and every one of those branches
  // was drawn in JSX where this package's node-only vitest could not reach it.
  // The contract also refuses the two promises this panel used to make about a
  // blocked row: that it is "retained through relaunch" and that Sync can move
  // it (D-2026-0909-8).
  const banner = panelSyncBanner(offline, platformDeviceName);
  /**
   * WHAT THE SYNC BUTTON SAYS ABOUT ITSELF.
   *
   * It used to say nothing: `void retryNow(load.id)` dropped the promise, so a
   * refusal that came straight back re-rendered this identical banner and the
   * control was indistinguishable from a dead one — which is exactly how the
   * 2026-09-08 smoke run recorded it ("tapped Sync: NOTHING happens").
   *
   * The headline is read HERE, at render, from the summary the finished pass
   * republished — never captured before the await (C-4).
   */
  const retryLine = retryFeedbackLine({
    phase: retryPhase,
    headline: banner?.alarming ? banner.headline : null,
  });
  const runRetry = async () => {
    setRetryPhase('pending');
    try {
      await retryNow(load.id);
    } finally {
      setRetryPhase('settled');
    }
  };

  const run = async (
    nextCommand: DriverWorkflowCommand,
    options?: WorkflowCommandOptions
  ) => {
    setError(null);
    try {
      await onCommand(nextCommand, options);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The workflow could not advance.');
      return false;
    }
  };

  const performNext = () => {
    if (!command) return;
    if (command === 'validate-vin') {
      setVinSheetVisible(true);
      return;
    }
    // The `confirm-*-inspection` branches that used to route into the
    // inspection are gone. Their states — `VinVerified` and `DeliveryArrived` —
    // now redirect to the Stop Workspace before this screen renders, so the
    // branches were unreachable, and a second route into the same work is
    // exactly what the redirect exists to delete (C-26).
    //
    // The `complete` native Alert double-confirm is gone too, and the reason
    // recorded here was WRONG. It said `DeliveryInspected` is "a state this
    // build no longer mints" — untrue since the owner decision in PR 369
    // retired the composite commands and kept the two-step machine, so every
    // signed delivery lands in exactly that state. (The PR number is written
    // without a leading hash on purpose: `foundation.test.ts` scans this
    // directory for `#[0-9a-f]{3,8}` to keep hardcoded colours out, and a
    // three-digit PR reference behind a hash is indistinguishable from one.)
    //
    // The conclusion survives on a better footing. Reaching `complete` means
    // the delivery is already signed, and the sync layer normally enqueues this
    // command itself the moment the confirmation lands (`chainedWorkflowCommand`,
    // §18 item 16) — so a driver who sees this button at all is one whose chain
    // could not run. A modal between them and the only advancing command left
    // is a second chance to get stuck, not a safety rail.
    void run(command, {
      captureLocation:
        command === 'arrive-pickup' || command === 'arrive-delivery',
    });
  };

  return (
    <>
      <View
        accessibilityLabel={`Driver workflow ${load.workflow.completedSteps} of ${load.workflow.totalSteps}`}
        style={[
          styles.panel,
          {
            backgroundColor: complete ? palette.successSoft : palette.instrumentDeep,
            borderColor: complete ? palette.success : palette.instrumentDeep,
          },
        ]}>
        <View style={styles.heading}>
          <View
            style={[
              styles.icon,
              {
                backgroundColor: complete
                  ? palette.success
                  : palette.instrumentAction,
              },
            ]}>
            <SymbolView
              name={complete ? 'checkmark.seal.fill' : 'arrow.forward.circle.fill'}
              tintColor={
                complete ? palette.instrumentInk : palette.onInstrumentAction
              }
              size={21}
            />
          </View>
          <View style={styles.copy}>
            <Text
              maxFontSizeMultiplier={1.6}
              style={[
                styles.eyebrow,
                {
                  color: complete ? palette.success : palette.instrumentAction,
                },
              ]}>
              {complete ? 'WORKFLOW COMPLETE' : 'NEXT REQUIRED ACTION'}
            </Text>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[
                styles.title,
                { color: complete ? palette.ink : palette.instrumentInk },
              ]}>
              {actionLabel ?? 'Load complete'}
            </Text>
            <Text
              maxFontSizeMultiplier={1.9}
              style={[
                styles.detail,
                {
                  color: complete
                    ? palette.muted
                    : palette.instrumentDeepMuted,
                },
              ]}>
              {complete
                ? 'Signed delivery evidence and earnings are recorded.'
                : progress
                  ? `${progress.done} of ${progress.total} vehicles inspected${progress.waived > 0 ? ` · ${progress.waived} released by dispatch` : ''} · every vehicle needs its own evidence`
                  : `${load.workflow.completedSteps} of ${load.workflow.totalSteps} controls complete · ${readableState(load.workflow.state)}`}
            </Text>
            {conditions && coverageProgress ? (
              <Text
                maxFontSizeMultiplier={2}
                style={[styles.detail, { color: palette.instrumentDeepMuted }]}>
                {conditionClaimSentence(
                  conditions,
                  coverageProgress.total > 0
                    ? {
                        inspected: coverageProgress.done,
                        total: coverageProgress.total - coverageProgress.waived,
                      }
                    : // A legacy single-VIN load has no per-vehicle row for the
                      // server to report against, so its one implicit vehicle
                      // counts as inspected only once the driver has SIGNED it
                      // on this device.
                      { inspected: conditions.signedVehicles, total: 1 }
                )}
              </Text>
            ) : null}
          </View>
        </View>

        {!complete ? (
          <View style={styles.action}>
            <FieldAction
              disabled={working}
              haptic="confirmation"
              label={working ? 'Saving…' : actionLabel ?? 'Continue'}
              onPress={performNext}
              // This panel is a Midnight instrument in both schemes, so its
              // action must take Bright Cyan rather than the light-surface one.
              tone="instrument"
            />
          </View>
        ) : null}

        {error ? (
          <View
            accessibilityRole="alert"
            style={[styles.error, { backgroundColor: palette.dangerSoft }]}>
            <Text
              maxFontSizeMultiplier={2}
              style={[styles.errorText, { color: palette.dangerInk }]}>
              {error}
            </Text>
          </View>
        ) : null}

        {banner ? (
          <View
            accessible={false}
            testID="offline-sync-summary"
            style={[
              styles.offline,
              {
                backgroundColor: banner.alarming
                  ? palette.dangerSoft
                  : palette.actionSoft,
              },
            ]}>
            <View style={styles.offlineCopy}>
              <Text
                maxFontSizeMultiplier={1.7}
                style={[
                  styles.offlineTitle,
                  { color: banner.alarming ? palette.dangerInk : palette.ink },
                ]}>
                {banner.headline}
              </Text>
              <Text
                maxFontSizeMultiplier={1.9}
                style={[styles.offlineDetail, { color: palette.muted }]}>
                {retryLine ?? banner.detail}
              </Text>
            </View>
            {banner.showSync ? (
              <FieldPressable
                accessibilityRole="button"
                accessibilityState={{ busy: retryPhase === 'pending' }}
                disabled={retryPhase === 'pending'}
                onPress={() => void runRetry()}
                restColor={palette.surfaceMuted}
                style={styles.syncButton}>
                <Text style={[styles.syncButtonText, { color: palette.ink }]}>
                  {retryPhase === 'pending' ? 'Syncing…' : 'Sync'}
                </Text>
              </FieldPressable>
            ) : null}
          </View>
        ) : null}
      </View>

      {inspectionPhase ? (
        <VehicleManifest
          load={load}
          locallyReported={locallyReported}
          onInspect={(vehicle) => onOpenInspection(inspectionPhase, vehicle.id)}
          onReportMissing={(vehicle) => {
            setMissingVehicle(vehicle);
            setMissingReason(MISSING_REASONS[0]);
            setMissingNote('');
          }}
          phase={inspectionPhase}
        />
      ) : null}

      <FieldFormSheet
        onClose={() => setMissingVehicle(null)}
        subtitle="This tells dispatch the car is not here. It does not complete the load — only dispatch can release a vehicle from the evidence it owes."
        title={
          missingVehicle
            ? `Report ${missingVehicle.vehicleInfo ?? 'this vehicle'} missing`
            : 'Report a vehicle missing'
        }
        visible={missingVehicle !== null}>
        <ChoiceChipGroup
          label="Reason"
          multiple={false}
          onChange={(values) => setMissingReason(values[0] ?? MISSING_REASONS[0])}
          options={MISSING_REASONS.map((reason) => ({
            label: reason,
            value: reason,
          }))}
          values={[missingReason]}
        />
        <FieldTextInput
          autoCorrect={false}
          hint="Optional. Anything dispatch needs to know to find it."
          label="Note"
          maxLength={300}
          onChangeText={setMissingNote}
          placeholder="Lot attendant checked rows F and G"
          testID="missing-vehicle-note"
          value={missingNote}
        />
        <FieldAction
          disabled={reporting || missingVehicle === null}
          haptic="caution"
          label={reporting ? 'Reporting…' : 'Report to dispatch'}
          onPress={() => {
            const vehicle = missingVehicle;
            if (!vehicle) return;
            const note = missingNote.trim();
            setError(null);
            setReporting(true);
            void onReportVehicleMissing(
              vehicle.id,
              note ? `${missingReason} — ${note}` : missingReason
            )
              .then(() => setMissingVehicle(null))
              .catch((cause: unknown) =>
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'The report could not be sent.'
                )
              )
              .finally(() => setReporting(false));
          }}
          tone="destructive"
        />
      </FieldFormSheet>

      {/*
        Mapped, never passed through. `load.vehicles` is assignable to
        `VinCaptureChoice[]` — TypeScript's structural typing does not mind the
        extra properties — so handing it over directly would put objects still
        carrying `rawVin` inside the sheet, where one `JSON.stringify` prints
        all 17 characters with no type error and no import to flag. Building
        the three fields here is what makes the runtime object VIN-free, and
        this file is still scanned by the blindness guard, so writing `rawVin`
        into the mapping is caught too.

        Keyed on the assigned vehicle so the chip selection re-derives after a
        refresh or a dispatch reassignment. The old inline version read that id
        once at panel mount and never again, so a manifest change under the
        driver left the chip pointing at the previous car. (There is no
        per-vehicle VIN loop to follow: validate-vin is a single transition per
        load, so this is about external changes, not about advancing.)
      */}
      <VinCaptureSheet
        choices={load.vehicles.map((vehicle) => ({
          id: vehicle.id,
          vehicleInfo: vehicle.vehicleInfo,
          vinLast6: vehicle.vinLast6,
        }))}
        initialVehicleId={load.workflow.vehicleId ?? load.vehicles[0]?.id ?? ''}
        key={load.workflow.vehicleId ?? load.vehicles[0]?.id ?? ''}
        onClose={() => setVinSheetVisible(false)}
        onSubmit={(vin, vehicleId) =>
          run('validate-vin', {
            vin,
            ...(vehicleId ? { vehicleId } : {}),
          })
        }
        visible={vinSheetVisible}
        working={working}
      />
    </>
  );
}

function readableState(state: string): string {
  return state.replace(/([a-z])([A-Z])/g, '$1 $2');
}

const styles = StyleSheet.create({
  panel: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    padding: 16,
    gap: 14,
  },
  heading: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  icon: {
    width: 42,
    height: 42,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  eyebrow: { ...mobileTypography.overline },
  title: { ...mobileTypography.title },
  detail: { ...mobileTypography.micro },
  action: { alignSelf: 'stretch' },
  error: {
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 11,
  },
  errorText: { ...mobileTypography.meta },
  // Cards on the canvas carry no hairline outline (rule 5) — this one sits
  // on the instrument panel above it, but stays a filled tonal card rather
  // than an outlined one for the same reason.
  offline: {
    minHeight: 58,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  offlineCopy: { flex: 1, minWidth: 0, gap: 2 },
  offlineTitle: { ...mobileTypography.label },
  offlineDetail: { ...mobileTypography.micro },
  syncButton: {
    minHeight: 44,
    minWidth: 64,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  syncButtonText: { ...mobileTypography.label },
});
