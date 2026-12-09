import { useCallback, useMemo, useReducer, useRef, useState } from 'react';
import { Text, useWindowDimensions, View } from 'react-native';
import * as Device from 'expo-device';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldScreen,
  SyncStatusBanner,
  useMobilePalette,
  type SignatureFieldHandle,
} from '@/design';
import {
  canFinish,
  captureProgress,
  captureReducer,
  initialCaptureState,
  nextAngle,
  preSignWarning,
  type CaptureStep,
} from '@billingclerk/core/capture-flow';
import { type PhotoAngle } from '@billingclerk/shared/inspection-shared';
import type { StopFeedbackAnswer } from '@billingclerk/shared/mobile/stop-feedback-contract';
import { frameBodyTypeFor } from '@billingclerk/shared/vehicle-frames-paths';
import { directInspectionSubject, tripInspectionSubject } from '@/domain/trip-inspection-subject';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  clearRefusalBackoff,
  closeOutStopIfComplete,
  enqueuePhoto,
  listSessionCommands,
  liveConditionMarks,
  loadSession,
  removeConditionMark,
  type DurableInspectionSession,
  type InspectionPhase,
  type OfflineCommand,
} from '@/inspection/repository';
import { finishInspection, requiredSignatureRoles } from '@/inspection/finish-contract';
import { hydrationDecision } from '@/inspection/session-hydration';
import { useSessionPersister } from './use-session-persister';
import { conditionExitSatisfied } from '@/inspection/condition-diagram-contract';
import { stepReadiness } from '@/inspection/inspection-review-contract';
import { captureHydration, suggestedAngleForSession } from '@/inspection/session-capture';
import type { SignatureRole } from '@/inspection/store';
import { syncInspectionSession } from '@/inspection/sync';
import {
  conditionDiagramRoute,
  guidedInspectionCameraRoute,
  tripCodReportRoute,
} from '@/navigation/routes';
import { parseInspectionScope } from '@/navigation/inspection-route-context';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import {
  initialStepForSession,
  inspectionFooterStatus,
  inspectionSyncStatus,
} from './inspection-screen-contract';
import { inspectionStyles as styles } from './inspection-screen.styles';
import { InspectionFooter, InspectionGate } from './inspection-status';
import { InspectionStepChips } from './inspection-step-chips';
import { InspectionStepContent } from './inspection-step-content';
import { StopFeedbackSheet } from './stop-feedback-sheet';
import { closeOutTripInspection, inspectionSyncMessage } from './inspection-trip-closeout';
import { skipInspectionFeedback, submitInspectionFeedback } from './use-inspection-feedback';

export function InspectionScreen({ onClose }: { onClose: () => void }) {
  const palette = useMobilePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const params = useLocalSearchParams<{
    id: string;
    phase?: string;
    vehicleId?: string;
    tripId?: string;
    stopId?: string;
    movementId?: string;
  }>();
  const { authenticationKey, executeWorkflow, getLoad, getTrip, isDemo, recordDemoSignature, refresh } =
    useApp();
  const { loadIntents, queueTripExecution } = useOfflineSync();
  const phase: InspectionPhase = params.phase === 'Delivery' ? 'Delivery' : 'Pickup';
  const vehicleId = params.vehicleId ?? null;
  const parsedScope = useMemo(
    () =>
      parseInspectionScope({
        tripId: params.tripId,
        stopId: params.stopId,
        movementId: params.movementId,
      }),
    [params.movementId, params.stopId, params.tripId]
  );
  const trip = parsedScope.kind === 'trip' ? getTrip(parsedScope.tripScope.tripId) : null;
  const directLoad = parsedScope.kind === 'direct' ? getLoad(params.id) : null;
  const subject = useMemo(
    () =>
      parsedScope.kind === 'trip' && trip
        ? tripInspectionSubject(trip, {
            loadId: params.id,
            phase,
            vehicleId,
            tripScope: parsedScope.tripScope,
          })
        : directLoad
          ? directInspectionSubject(directLoad, phase, vehicleId)
          : null,
    [directLoad, params.id, parsedScope, phase, trip, vehicleId]
  );
  const [capture, dispatch] = useReducer(captureReducer, undefined, initialCaptureState);
  const [session, setSession] = useState<DurableInspectionSession | null>(null);
  const [step, setStep] = useState<CaptureStep>('photos');
  const [cameraAngle, setCameraAngle] = useState<PhotoAngle>('front');
  const [signerName, setSignerName] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [feedbackVisible, setFeedbackVisible] = useState(false);
  const [commands, setCommands] = useState<OfflineCommand[]>([]);
  // D2-7: `SignatureFieldHandle.hasInk()` is a ref read, so the footer never
  // re-rendered when the pad gained its first stroke. The pads report the
  // empty↔drawn transition instead.
  const [signerInk, setSignerInk] = useState(false);
  const [driverInk, setDriverInk] = useState(false);
  const signerRef = useRef<SignatureFieldHandle>(null);
  const driverRef = useRef<SignatureFieldHandle>(null);
  const sessionRef = useRef<DurableInspectionSession | null>(null);
  const finishingRef = useRef(false);

  const commitSession = useCallback((next: DurableInspectionSession) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  // Durable-per-keystroke write queue (`inspection/session-persist.ts`, D-2026-0909-9).
  const {
    persist,
    settlePersistence,
    persistenceQueue,
    writesOutstanding,
    hydratedKeyRef,
    signerNameRef,
    updateSignerName,
  } = useSessionPersister(sessionRef, commitSession, setSignerName);

  const refreshCommands = useCallback(async (sessionKey: string) => {
    setCommands(await listSessionCommands(sessionKey));
  }, []);

  useFocusEffect(
    useCallback(() => {
      let mounted = true;
      setLoadError(null);
      if (!subject) {
        setLoadError(
          parsedScope.kind === 'invalid'
            ? 'This Trip inspection link is incomplete. Return to the stop and open it again.'
            : 'This vehicle is not in the current Trip or load snapshot.'
        );
        return () => undefined;
      }
      loadSession(params.id, phase, vehicleId, subject.identity.tripScope)
        .then((stored) => {
          if (!mounted) return;
          // Re-runs on every loads refresh (`subject` identity) while the store
          // may lag the driver's keystrokes (D-2026-0909-9, C-81).
          const first = hydratedKeyRef.current !== stored.key;
          const decision = hydrationDecision({
            firstHydration: first,
            stored: {
              signerName: stored.signerName,
              updatedAt: stored.updatedAt,
            },
            local: {
              signerName: signerNameRef.current,
              sessionUpdatedAt: sessionRef.current?.updatedAt ?? null,
              writesOutstanding: writesOutstanding(),
            },
          });
          if (decision.commitStored || !sessionRef.current) commitSession(stored);
          if (stored.finishQueuedAt && !stored.feedback.answer && !stored.feedback.dismissedAt) {
            setFeedbackVisible(true);
          }
          void refreshCommands(stored.key);
          if (decision.seedSignerName !== null) updateSignerName(decision.seedSignerName);
          // The same derivation the Stop Workspace uses to open the camera at the
          // owed angle. One copy, because two would drift silently.
          dispatch(captureHydration(stored));
          setCameraAngle(suggestedAngleForSession(stored));
          // F8: restore the step once per session; later re-hydrations leave the
          // driver where they are.
          if (first) {
            const restoredStep = initialStepForSession(stored);
            setStep(restoredStep);
            dispatch({ type: 'goToStep', step: restoredStep });
          }
          hydratedKeyRef.current = stored.key;
        })
        .catch((cause: unknown) => {
          if (!mounted) return;
          setLoadError(
            cause instanceof Error ? cause.message : 'Saved inspection data could not be loaded.'
          );
        });
      return () => {
        mounted = false;
      };
    }, [
      commitSession,
      dispatch,
      params.id,
      phase,
      refreshCommands,
      setCameraAngle,
      setFeedbackVisible,
      updateSignerName,
      writesOutstanding,
      hydratedKeyRef,
      signerNameRef,
      setStep,
      subject,
      parsedScope.kind,
      vehicleId,
    ])
  );

  if (loadError || !subject || !session) {
    return <InspectionGate error={loadError} onBack={onClose} palette={palette} />;
  }

  // The SAME call the diagram screen and the camera guide make, with BOTH
  // fields off the LOAD (never a per-vehicle field) — a per-vehicle body type
  // here would draw one silhouette on the review step's diagram and another
  // on the full diagram screen for the same car.
  const bodyType = frameBodyTypeFor(subject.vehicleType, subject.vehicleInfo);
  const progress = captureProgress(capture);
  const syncedCount = session.evidence.filter((item) => item.status === 'done').length;
  const pendingCount = commands.filter((command) => command.status !== 'done').length;
  const failedCount = commands.filter(
    (command) =>
      command.status === 'retryable' ||
      command.status === 'needs_attention' ||
      command.status === 'blocked'
  ).length;
  const signWarning = preSignWarning(capture);
  const syncStatus = inspectionSyncStatus({
    failedCount,
    pendingCount,
    working,
  });
  /**
   * D2-7. Every step's primary was drawn at full strength regardless of whether
   * the step was satisfied. `conditionStated` is `conditionExitSatisfied` — the
   * EXISTING single authority for the S2 three-way (a mark, OR a no-damage
   * attestation, OR a ticked visibility chip), not a fourth spelling of it, so
   * a driver who honestly marked "Dirty vehicle" still passes review.
   */
  const readiness = stepReadiness(step, {
    // `progress`, not a second `canProceedToSign` call site: the reducer's own
    // coverage tally is the value `canFinish` is built on, and this screen is
    // guarded (`session-capture.test.ts`) against reaching for the weaker
    // eight-angle predicate directly — a missed call site there type-checks,
    // lints clean, and only shows up as a driver signing a car nobody said
    // anything about.
    requiredPhotosCovered: progress.done === progress.total,
    photoCount: progress.done,
    photoTotal: progress.total,
    conditionStated: conditionExitSatisfied({
      liveMarks: liveConditionMarks(session).length,
      noDamageAt: session.conditionNoDamageAt,
      conditions: session.conditions,
    }),
    signerNameEntered: signerName.trim().length > 0,
    // Roles already STAGED on disk are not outstanding, so a retry after a
    // failed sync does not ask for ink that is already saved.
    missingSignatureRoles: requiredSignatureRoles(phase, session.signatures).filter(
      (role) => !(role === 'driver' ? driverInk : signerInk)
    ),
  });
  // The sign step owes BOTH: the legal handoff (`readiness`, name + signature)
  // and the evidence gate `canFinish` already enforced (all eight angles plus a
  // stated condition). The chips let a driver jump straight here, so the
  // stronger gate has to be re-asserted rather than assumed from the path.
  const finishBlocked = step === 'sign' && !canFinish(capture);
  const primaryReady = readiness.ready && !finishBlocked;
  const blockedReason = finishBlocked ? signWarning : readiness.reason;

  const removeMark = async (id: string) => {
    await settlePersistence();
    try {
      const next = await removeConditionMark(sessionRef.current ?? session, id);
      commitSession(next);
      await refreshCommands(next.key);
      setMessage('Condition mark removed.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The condition mark could not be removed.');
    }
  };

  const capturePhoto = async (uri: string) => {
    await settlePersistence();
    const next = await enqueuePhoto(sessionRef.current ?? session, uri, cameraAngle);
    commitSession(next);
    await refreshCommands(next.key);
    const action = { type: 'photoCaptured' as const, angle: cameraAngle };
    dispatch(action);
    const suggested = nextAngle(captureReducer(capture, action));
    if (suggested) setCameraAngle(suggested);
    setMessage('Saved safely on this device. Sync whenever signal is available.');
  };

  const openCamera = (angle: PhotoAngle) => {
    setCameraAngle(angle);
    if (!Device.isDevice) {
      setMessage(
        `Live guided capture requires a physical ${platformDeviceName}. Choose this photo from Photos below.`
      );
      return;
    }
    router.push(
      guidedInspectionCameraRoute(
        params.id,
        phase,
        angle,
        vehicleId ?? undefined,
        undefined,
        subject.identity.tripScope ?? undefined
      ) as unknown as Href
    );
  };

  // No device gate, unlike the camera: the diagram takes no photo and is fully
  // exercisable in the Simulator, which is the testability the standalone
  // surface buys.
  const openCondition = () =>
    router.push(
      conditionDiagramRoute(
        params.id,
        phase,
        vehicleId ?? undefined,
        subject.identity.tripScope ?? undefined
      ) as unknown as Href
    );

  /**
   * The Sync button on THIS screen, which must mean the same thing as the one
   * on the workflow panel.
   *
   * A refused command carries a future `nextAttemptAt` and the eligible-command
   * selector skips anything not yet due, so a bare sync behind a button the
   * driver just pressed does nothing. Only the driver-initiated path clears the
   * backoff; the internal calls at finish/save deliberately do not.
   */
  const retrySync = async (
    startingSession: DurableInspectionSession
  ): Promise<DurableInspectionSession> => {
    await clearRefusalBackoff(subject.identity.loadId);
    return syncCurrent(startingSession);
  };

  const syncCurrent = async (
    startingSession: DurableInspectionSession,
    manageWorking = true
  ): Promise<DurableInspectionSession> => {
    await settlePersistence();
    let current = sessionRef.current ?? startingSession;
    if (manageWorking) setWorking(true);
    setMessage(null);
    try {
      const summary = await syncInspectionSession(current.key, {
        authenticationKey,
        isDemo,
        executeWorkflow,
        // R3-4: this foreground send is the drain "Finish delivery" actually
        // runs, and it was the one that did not record the demo signature —
        // so the `confirm-workflow` queued right behind the signature was
        // refused `inspection_missing` and the load never advanced. Not a
        // fallback for the background drain: BOTH pass it, because either can
        // be the pass that carries the signature.
        onDemoSigned: recordDemoSignature,
        onSession: (next) => {
          current = next;
          commitSession(next);
          void refreshCommands(next.key);
        },
      });
      current = summary.session;
      commitSession(current);
      await refreshCommands(current.key);
      setMessage(inspectionSyncMessage(summary));
      return current;
    } finally {
      if (manageWorking) setWorking(false);
    }
  };

  /** The signature pad that collects a role. Only the driver has its own. */
  const captureSignature = (role: SignatureRole) =>
    Promise.resolve((role === 'driver' ? driverRef : signerRef).current?.capture());

  const finish = async () => {
    if (finishingRef.current) return;
    setWorking(true);
    setMessage(null);
    const outcome = await finishInspection(
      finishingRef,
      {
        phase,
        signerName,
        // `canFinish`, not `canProceedToSign`: finishing additionally requires
        // the vehicle's condition to have been STATED. This is Layer 1 —
        // `sign-inspection` is never minted unsatisfied, so the send-time check
        // in `transport.ts` is a backstop rather than a routine refusal.
        canSign: canFinish(capture),
        signWarning,
      },
      {
        persist,
        captureSignature,
        sync: (next) => syncCurrent(next, false),
        onSession: commitSession,
        onCommands: refreshCommands,
        refreshLoads: refresh,
        // The manifest comes from the LOAD, which only this layer can see.
        closeOutIfComplete: async (id, forPhase) => {
          if (subject.identity.tripScope) return;
          await closeOutStopIfComplete(id, forPhase, subject.manifestVehicleIds);
        },
      }
    );
    if (outcome.status !== 'busy') {
      setMessage(outcome.message);
      // No auto-open here. The Stop Feedback question is about "the people at
      // this location", asked the instant a signature lands — while the phone
      // may still be in a customer's hand. The Workspace hosts it now, gated
      // on the whole stop rather than one vehicle's signature (A14). The
      // focus-effect check above is the recovery path only: a driver who
      // re-opens THIS vehicle's inspection screen after finishing it still
      // sees the prompt, so nothing already queued becomes unreachable.
    }
    const tripCloseout = await closeOutTripInspection({
      outcomeStatus: outcome.status,
      subject,
      trip,
      loadIntents: loadIntents[subject.identity.loadId] ?? [],
      queueTripExecution,
    });
    if (tripCloseout.kind === 'cod') {
      setWorking(false);
      router.replace(
        tripCodReportRoute({
          loadId: subject.identity.loadId,
          ...tripCloseout.scope,
        }) as unknown as Href
      );
      return;
    }
    if (tripCloseout.kind === 'queued') {
      setMessage(tripCloseout.message);
      setTimeout(onClose, 550);
    } else if (tripCloseout.kind === 'failed') {
      setMessage(tripCloseout.message);
    }
    setWorking(false);
  };

  const feedbackContext = () => ({
    session,
    sessionRef,
    persistenceQueue: persistenceQueue(),
    working,
    setWorking,
    commitSession,
    refreshCommands,
    syncCurrent,
    refreshLoads: refresh,
    onClose,
    setFeedbackVisible,
    setMessage,
  });
  const submitFeedback = (answer: StopFeedbackAnswer, notes: string) =>
    submitInspectionFeedback(feedbackContext(), answer, notes);
  const skipFeedback = () => skipInspectionFeedback(feedbackContext());

  const goTo = (next: CaptureStep) => {
    setStep(next);
    dispatch({ type: 'goToStep', step: next });
    setMessage(null);
  };

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <FieldScreen
        contentContainerStyle={[styles.content, accessibilityLayout && styles.contentAccessibility]}
        keyboardShouldPersistTaps="handled">
        {/* D2-9: no "DELIVERY EVIDENCE" eyebrow. This is a pushed screen whose
            NATIVE header already reads "Delivery inspection" (see
            `app/inspection/[id].tsx`), so the overline restated the header one
            line below it — spec §1: the body starts with the OBJECT. */}
        <View style={styles.heading}>
          <Text maxFontSizeMultiplier={1.7} style={[styles.title, { color: palette.ink }]}>
            {subject.vehicleInfo ?? 'Vehicle condition'}
          </Text>
          <Text maxFontSizeMultiplier={1.9} style={[styles.subtitle, { color: palette.muted }]}>
            {subject.loadNumber ?? 'Unnumbered load'} ·{' '}
            {phase === 'Pickup' ? subject.origin : subject.destination}
          </Text>
        </View>

        <InspectionStepChips onStep={goTo} palette={palette} step={step} />

        {/* The one message channel (S4): no standing "0 synced" card (M-30). */}
        {message || failedCount > 0 ? (
          <SyncStatusBanner
            message={message}
            onSync={() => void retrySync(session)}
            pending={pendingCount}
            status={syncStatus}
            synced={syncedCount}
          />
        ) : null}

        <InspectionStepContent
          accessibilityLayout={accessibilityLayout}
          bodyType={bodyType}
          cameraAngle={cameraAngle}
          capturePhoto={capturePhoto}
          driverRef={driverRef}
          openCamera={openCamera}
          onDriverInk={setDriverInk}
          onSignerInk={setSignerInk}
          openCondition={openCondition}
          palette={palette}
          persist={persist}
          phase={phase}
          progress={progress}
          removeMark={removeMark}
          session={session}
          setMessage={setMessage}
          setSignerName={updateSignerName}
          signerName={signerName}
          signerRef={signerRef}
          signWarning={signWarning}
          step={step}
          syncedCount={syncedCount}
        />

        {accessibilityLayout ? (
          <InspectionFooter
            accessibilityLayout
            blockedReason={blockedReason}
            embedded
            onBack={onClose}
            onFinish={finish}
            onStep={goTo}
            palette={palette}
            phase={phase}
            ready={primaryReady}
            signed={session.signedAt !== null}
            status={inspectionFooterStatus(syncStatus, {
              pending: pendingCount,
            })}
            step={step}
            working={working}
          />
        ) : null}
      </FieldScreen>

      {!accessibilityLayout ? (
        <InspectionFooter
          accessibilityLayout={false}
          blockedReason={blockedReason}
          onBack={onClose}
          onFinish={finish}
          onStep={goTo}
          palette={palette}
          phase={phase}
          ready={primaryReady}
          signed={session.signedAt !== null}
          status={inspectionFooterStatus(syncStatus, { pending: pendingCount })}
          step={step}
          working={working}
        />
      ) : null}
      <StopFeedbackSheet
        loadNumber={subject.loadNumber}
        location={phase === 'Pickup' ? subject.origin : subject.destination}
        onSkip={() => void skipFeedback()}
        onSubmit={submitFeedback}
        partyName={signerName.trim() || session.signerName}
        phase={phase}
        visible={feedbackVisible}
        working={working}
      />
    </View>
  );
}
