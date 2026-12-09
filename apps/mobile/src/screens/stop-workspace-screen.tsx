import { ExternalLoadWorkspace } from "@/screens/external-load-workspace";
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import * as Device from 'expo-device';
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
  type Href,
} from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ExceptionDisclosureRow,
  FieldAction,
  FieldAlert,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  ScreenIdentityHeader,
  useMobilePalette,
} from '@/design';
import { stopIdentity, stopPhaseForLoad } from '@/domain/stop';
import {
  effectiveWorkflowState,
  locallyReportedVehicles,
} from '@/offline/driver-outbox-contract';
import { vinRefusalNotice } from '@/offline/driver-input-refusal';
import { StopVinGate } from '@/components/stop-vin-gate';
import { stopFeedbackActions } from '@/screens/stop-feedback-actions';
import { platformDeviceName } from '@/lib/platform-copy';
import type { InspectionPhase } from '@/domain/types';
import {
  conditionMarkCountsByVehicle,
  loadSession,
  locallyAccountedVehicleIds,
  sessionsForStop,
  type DurableInspectionSession,
} from '@/inspection/repository';
import {
  photoCoverageByVehicle,
  suggestedAngleForSession,
} from '@/inspection/session-capture';
import {
  guidedInspectionCameraRoute,
  inspectionRoute,
  stopCloseoutRoute,
} from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import {
  STOP_WORKSPACE_COPY,
  stopIdentityMeta,
  stopVehicleEntry,
  stopWorkspaceModel,
  type StopVehicleRow,
  type StopWorkspaceModel,
} from './stop-workspace-contract';
import {
  stopFeedbackMayRender,
  stopFeedbackSubmissionKey,
  type StopFeedbackSessionRow,
} from './stop-feedback-host-contract';
import { StopFeedbackSheet } from './stop-feedback-sheet';
import { StopVehicleRowView } from './stop-vehicle-row';

/**
 * The Stop Workspace — everything this stop still needs, on one surface.
 *
 * This screen DECIDES nothing. Row states, the primary action, the closeout
 * gate and its refusal wording all come from `stop-workspace-contract.ts`,
 * which is asserted in node; this file draws them. That split is what makes a
 * screen testable in a package with no React renderer, and it is the same
 * arrangement the Kinetic Capacity primitives use.
 *
 * Its footer is the EXPLICIT closeout affordance A9 owed. `closeOutStopIfComplete`
 * on the finish path covers the common case — the last car lands and the stop
 * closes itself — but a driver whose last vehicle was released by dispatch, or
 * signed on another device, had no way to say "that is the whole stop" until
 * this button existed.
 */
function NativeStopWorkspaceScreen() {
  const palette = useMobilePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const params = useLocalSearchParams<{ id: string }>();
  const { getLoad, isReady } = useApp();
  const { loadIntents } = useOfflineSync();
  const load = getLoad(params.id);

  const [locallyAccounted, setLocallyAccounted] = useState<ReadonlySet<string>>(
    new Set()
  );
  const [markCounts, setMarkCounts] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  /**
   * Required angles captured per vehicle, on THIS device.
   *
   * Derived from the same `sessionsForStop` read the feedback host already
   * makes — one store round trip, two readers — and refreshed on focus with
   * everything else, because coming back from the camera with two more photos
   * is exactly what changed while the driver was away.
   */
  const [photoCounts, setPhotoCounts] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  const [message, setMessage] = useState<string | null>(null);
  /**
   * The vehicle the driver tapped while the observed VIN was still owed.
   *
   * Held so the VIN sheet can hand them straight into the car they chose. The
   * gate costs no extra tap — the sheet opens on the tap that was already going
   * to open the vehicle, and the driver continues into it on submit — which is
   * what keeps §9's budget honest. An always-drawn "capture VIN" row above the
   * list would have cost one deliberate tap on every load, forever, to serve a
   * step that happens once.
   */
  const [vinPendingRow, setVinPendingRow] = useState<StopVehicleRow | null>(null);
  // The Stop Feedback host. One sheet for the whole (loadId, phase) stop, not
  // one per vehicle session — see `stop-feedback-host-contract.ts`. Kept as
  // the full sessions (not the trimmed rows the contract reasons over) because
  // `queueStopFeedback` needs a real session to attach the command to.
  const [feedbackSessions, setFeedbackSessions] = useState<
    DurableInspectionSession[]
  >([]);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [feedbackWorking, setFeedbackWorking] = useState(false);

  const phase: InspectionPhase | null = load ? stopPhaseForLoad(load) : null;
  const manifestIds = load?.vehicles.map((vehicle) => vehicle.id) ?? [];

  // Re-read on focus, not on mount: the driver leaves for a vehicle and comes
  // back, and the device's own accounting is exactly what changed while away.
  useFocusEffect(
    useCallback(() => {
      if (!load || !phase) return;
      let mounted = true;
      void Promise.all([
        locallyAccountedVehicleIds(load.id, phase, manifestIds),
        conditionMarkCountsByVehicle(load.id, phase, manifestIds),
        sessionsForStop(load.id, phase),
      ])
        .then(([accounted, counts, sessions]) => {
          if (!mounted) return;
          setLocallyAccounted(accounted);
          setMarkCounts(counts);
          setFeedbackSessions(sessions);
          setPhotoCounts(
            photoCoverageByVehicle(sessions, load.id, manifestIds)
          );
          if (stopFeedbackMayRender(sessions.map(feedbackRow), manifestIds)) {
            setFeedbackVisible(true);
          }
        })
        .catch((cause: unknown) => {
          if (!mounted) return;
          setMessage(
            cause instanceof Error
              ? cause.message
              : 'Saved inspection data could not be read.'
          );
        });
      return () => {
        mounted = false;
      };
      // `manifestIds` is derived from `load` on every render; depending on the
      // array identity would re-run this effect forever.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load?.id, phase])
  );

  // The load is unresolved on a cold start from a deep link or a push. Hold on
  // a skeleton and decide ONCE — rendering an empty stop and then yanking it is
  // how a driver ends up tapping a control that moved.
  if (!isReady) {
    return (
      <View style={[skeletonStyles.screen, { backgroundColor: palette.canvas }]}>
        <Text style={[skeletonStyles.text, { color: palette.muted }]}>
          Loading this stop…
        </Text>
      </View>
    );
  }

  if (!load || !phase) {
    return (
      <View style={[skeletonStyles.screen, { backgroundColor: palette.canvas }]}>
        <FieldAlert
          tone="warning"
          title="This load is not on this device"
          detail="Reconnect and open it from Today."
        />
      </View>
    );
  }

  const identity = stopIdentity(load, phase);
  const intents = loadIntents[params.id] ?? [];
  const model = stopWorkspaceModel({
    load,
    phase,
    locallyAccounted,
    locallyReported: locallyReportedVehicles(intents),
    markCounts,
    photoCounts,
    // The state INTENTS INCLUDED. A VIN captured a second ago is durable but
    // not yet acknowledged by the server, and reading the server's state alone
    // would ask for it again on the next vehicle.
    effectiveState: effectiveWorkflowState(load.workflow.state, intents, load.cargoInspectionPolicy ? "external" : "native"),
    deviceName: platformDeviceName,
  });
  const primaryAction =
    model.primaryAction.kind === 'none' ? null : model.primaryAction;
  // The server refused the VIN the driver typed. That command has been RETIRED
  // — no blocked row, no attention state, no Sync chip anywhere — so this
  // sentence is the only trace of it, and it has to be on the two surfaces the
  // driver can answer it from: here, and the sheet itself.
  const vinNotice = vinRefusalNotice(intents, load.vehicles, load.vinLast6);

  const openVehicle = async (row: StopVehicleRow) => {
    if (!row.actionable) return;
    // THE VIN GATE. `validate-vin` is the load's first step and the workspace is
    // the only surface a driver can reach in this state — `stop-redirect` sends
    // every `work` state here, and the load-detail panel that used to own this
    // command is unreachable from it. Without the gate the stop is signed and
    // closed out from `PickupArrived`, and the confirm is refused for a step the
    // driver was never offered.
    //
    // Placed on the FIRST vehicle entry, not on arrival: this is the moment the
    // driver is standing at a car with the plate in front of them, which is the
    // only moment the observed VIN means anything.
    if (model.vinRequired) {
      setVinPendingRow(row);
      return;
    }
    // STATE-BASED, not device-only. A car whose eight required angles are
    // already on this phone opens REVIEW — thumbnails, odometer, conditions,
    // signature — because reopening the camera the driver just finished with is
    // what made the evidence unreachable and the car unfinishable on a device.
    if (
      stopVehicleEntry(Boolean(Device.isDevice), row.photosComplete) ===
      'inspection'
    ) {
      router.push(
        inspectionRoute(
          load.id,
          phase,
          row.vehicleId ?? undefined
        ) as unknown as Href
      );
      return;
    }
    // `loadSession` is a pure read: it returns an in-memory session when none is
    // stored, and persists nothing. Opening a row must never mint a session for
    // a car the driver only glanced at.
    const session = await loadSession(load.id, phase, row.vehicleId);
    router.push(
      guidedInspectionCameraRoute(
        load.id,
        phase,
        suggestedAngleForSession(session),
        row.vehicleId ?? undefined
      ) as unknown as Href
    );
  };

  // The workspace no longer closes the stop in place. It opens the Closeout,
  // which is where the driver reads what they are asserting — the condition
  // claim, the COD state, the blockers — before the load advances. The gate on
  // this footer is unchanged; only its destination is.
  const openCloseout = () =>
    router.push(stopCloseoutRoute(load.id) as unknown as Href);

  // `submitStopFeedbackForStop` only persists — one atomic write that queues
  // `submit-feedback` on the chosen session AND stamps `dismissedAt` on every
  // sibling. Without the sibling stamp, re-opening ANY other
  // vehicle's inspection screen re-prompted for feedback the driver already
  // gave (its per-session recovery check sees `finishQueuedAt` with no
  // `answer`/`dismissedAt`). It does not sync: the OfflineSyncProvider
  // mounted at the app root already drains every session's commands on
  // reconnect and foreground — the same path every photo and signature
  // already travels — so this screen never talks to the workflow API of its
  // own accord.
  const { submitStopFeedback, skipStopFeedback } = stopFeedbackActions({
    loadId: load.id,
    manifestIds,
    phase,
    setFeedbackSessions,
    setFeedbackVisible,
    setFeedbackWorking,
    setMessage,
    working: feedbackWorking,
  });

  const feedbackSubmissionKey = stopFeedbackSubmissionKey(
    feedbackSessions.map(feedbackRow),
    manifestIds
  );
  const feedbackPartyName =
    feedbackSessions.find((session) => session.key === feedbackSubmissionKey)
      ?.signerName ?? null;

  return (
    <>
    <ScrollView
      contentContainerStyle={styles.content}
      style={{ backgroundColor: palette.canvas }}>
      {/* The date is meta text, never a badge: blue is the action-only signal
          (M-25) and a date is not a status. The badge itself is gone unless
          the stop is genuinely finished — "Open" on every open stop forever
          names no exception and is decoration (spec §0, D1-3). The eyebrow is
          gone too: the native header above already says "This stop", and a
          pushed screen's body starts with the object (spec §1). */}
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        badgeLabel={model.headerBadge ?? undefined}
        badgeTone="success"
        eyebrow=""
        subtitle={stopIdentityMeta(identity)}
        title={identity.placeLine}
      />

      {/* THE one sync sentence on this screen (D1-1). The strip that used to
          sit here said the same thing in different words beside a one-slot
          progress lozenge, and the vehicle card said it twice more. Two
          authorities, one sentence, never summed. */}
      <Text
        accessibilityRole="text"
        maxFontSizeMultiplier={1.8}
        style={[styles.accountability, { color: palette.ink }]}>
        {model.accountabilityLine}
      </Text>

      {/* Titled with the message itself, not with the screen's own name — a
          banner headlined "This stop" on the stop screen tells nobody
          anything (D1-7). */}
      {message ? (
        <FieldAlert tone="info" title={message} detail="" />
      ) : null}

      {vinNotice ? (
        <FieldAlert tone="warning" title={vinNotice} detail="" />
      ) : null}

      {model.terminal ? (
        <TerminalSummary model={model} onDone={() => router.back()} />
      ) : null}

      {identity.instructions ? (
        <View
          style={[
            styles.block,
            { backgroundColor: palette.surface, borderColor: palette.line },
          ]}>
          <Text style={[styles.blockTitle, { color: palette.ink }]}>
            Facility instructions
          </Text>
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.blockBody, { color: palette.muted }]}>
            {identity.instructions}
          </Text>
        </View>
      ) : null}

      {model.blockers.length > 0 ? (
        <View style={styles.list}>
          <Text style={[styles.blockTitle, { color: palette.ink }]}>
            Blockers
          </Text>
          {model.blockers.map((blocker) => (
            <ExceptionDisclosureRow
              key={blocker.id}
              defaultExpanded
              detail={blocker.detail}
              title={blocker.title}
              tone={blocker.tone}
            />
          ))}
        </View>
      ) : null}

      <View style={styles.list}>
        {model.rows.map((row) => (
          <StopVehicleRowView
            key={row.vehicleId ?? `legacy-${row.position}`}
            row={row}
            onPress={() => void openVehicle(row)}
          />
        ))}
      </View>

      {primaryAction ? (
        <FieldAction
          haptic="confirmation"
          label={primaryAction.label}
          onPress={() => {
            const target = model.rows.find(
              (row) => row.vehicleId === primaryAction.vehicleId
            );
            if (target) void openVehicle(target);
          }}
        />
      ) : null}

      {/* NEVER two stacked full-width slabs (spec §5, D1-4). While the stop is
          blocked the closeout is a REASON, not a dead grey button under the
          live blue one — "Start first vehicle" is the only slab, and the line
          below it says what still owes. The moment the gate opens, the
          workspace has no other primary (`resolvePrimaryAction` returns
          `none` once nothing is awaiting) and "Complete delivery" becomes the
          one thing to tap. */}
      {model.closeout ? (
        <View style={styles.footer}>
          {model.closeout.enabled ? (
            <FieldAction
              haptic="confirmation"
              label={model.closeout.label}
              onPress={openCloseout}
            />
          ) : model.closeout.reason ? (
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.reason, { color: palette.muted }]}>
              {model.closeout.reason}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
    <StopVinGate
      load={load}
      notice={vinNotice}
      onCaptured={(row) => {
        setVinPendingRow(null);
        // Straight into the car they tapped. The gate must not cost a second
        // tap to get where they were already going.
        if (row) void openVehicle({ ...row });
      }}
      onClose={() => setVinPendingRow(null)}
      onError={setMessage}
      pendingRow={vinPendingRow}
    />
    <StopFeedbackSheet
      loadNumber={load.loadNumber}
      location={identity.placeLine}
      onSkip={() => void skipStopFeedback()}
      onSubmit={submitStopFeedback}
      partyName={feedbackPartyName}
      phase={phase}
      visible={feedbackVisible}
      working={feedbackWorking}
    />
    </>
  );
}

/** The shape `stop-feedback-host-contract.ts` reasons over — trimmed off the
 *  full durable session so the decision stays independent of every OTHER
 *  field a session carries. */
function feedbackRow(
  session: DurableInspectionSession
): StopFeedbackSessionRow {
  return {
    key: session.key,
    vehicleId: session.vehicleId,
    finishQueuedAt: session.finishQueuedAt,
    feedback: {
      answer: session.feedback.answer,
      dismissedAt: session.feedback.dismissedAt,
    },
  };
}

function TerminalSummary({
  model,
  onDone,
}: {
  model: StopWorkspaceModel;
  onDone: () => void;
}) {
  const palette = useMobilePalette();
  return (
    <View
      style={[
        styles.block,
        { backgroundColor: palette.surface, borderColor: palette.line },
      ]}>
      <Text style={[styles.blockTitle, { color: palette.ink }]}>
        {STOP_WORKSPACE_COPY.terminalTitle}
      </Text>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.blockBody, { color: palette.muted }]}>
        {model.rows.length} on the manifest, {model.accountability.confirmed}{' '}
        confirmed.
      </Text>
      <FieldAction label={STOP_WORKSPACE_COPY.terminalAction} onPress={onDone} />
    </View>
  );
}

const skeletonStyles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: mobileSpacing[4],
    gap: mobileSpacing[3],
  },
  text: {
    ...mobileTypography.meta,
  },
});

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileSpacing[4],
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  block: {
    borderWidth: 1,
    borderRadius: mobileRadius.card,
    padding: mobileSpacing[3],
    gap: mobileSpacing[2],
  },
  blockTitle: {
    ...mobileTypography.sectionTitle,
  },
  blockBody: {
    ...mobileTypography.body,
  },
  list: {
    gap: mobileSpacing[2],
  },
  footer: {
    gap: mobileSpacing[2],
  },
  reason: {
    ...mobileTypography.meta,
  },
  accountability: {
    ...mobileTypography.meta,
  },
});

export function StopWorkspaceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getLoad } = useApp();
  const load = getLoad(id);
  return load?.cargoInspectionPolicy ? <ExternalLoadWorkspace load={load} /> : <NativeStopWorkspaceScreen />;
}
