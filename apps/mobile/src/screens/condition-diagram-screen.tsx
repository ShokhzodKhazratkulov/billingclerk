import { useCallback, useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
  type Href,
} from 'expo-router';
import {
  DAMAGE_CODES,
  type FrameViewValue,
} from '@billingclerk/shared/inspection-shared';
import { bodyAreaLabel } from '@billingclerk/shared/inspection-body-area';
import {
  recognizeFrameBodyType,
  type FrameBodyType,
} from '@billingclerk/shared/vehicle-frames-paths';
import { canProceedToSign } from '@billingclerk/core/capture-flow';
import {
  directInspectionSubject,
  tripInspectionSubject,
} from '@/domain/trip-inspection-subject';
import {
  confirmDeliberateAction,
  confirmDestructiveAction,
  FieldAction,
  FieldAlert,
  LARGE_TEXT_STACK_SCALE,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { ConditionDiagramPanel } from '@/design/inspection/condition-diagram-panel';
import {
  anchorForView,
  conditionActionModel,
  conditionPanels,
  resolveSavedMarkId,
  NO_DAMAGE_CONFIRMATION,
} from '@/inspection/condition-diagram-contract';
import { captureStateForSession } from '@/inspection/session-capture';
import { conditionSheetState } from '@/inspection/condition-sheet-contract';
import { angleForFrameView } from '@/inspection/guided-camera-contract';
import {
  attestNoDamage,
  enqueueConditionMark,
  liveConditionMarks,
  loadSession,
  removeConditionMark,
  replaceConditionMark,
  type ConditionMarkInput,
  type DurableInspectionSession,
  type InspectionPhase,
} from '@/inspection/repository';
import { guidedInspectionCameraRoute } from '@/navigation/routes';
import { parseInspectionScope } from '@/navigation/inspection-route-context';
import { useApp } from '@/providers/app-provider';
import {
  ConditionMarkEditor,
  type ConditionMarkDraft,
} from './condition-mark-editor';

/**
 * The whole-vehicle condition diagram — every view of the car on one surface.
 *
 * A portrait ROUTE, not a modal inside the camera. That is what lets the driver
 * open it whatever angle they are standing at, and it is also what makes the
 * surface reachable in the Simulator, where `cameraPreview` stubs the camera and
 * nothing inside it can be exercised.
 *
 * This screen holds NO panel geometry. Each panel measures itself and resolves
 * its own taps and markers against its own rect; a screen-level size shared
 * across five panels of different aspect ratios is the exact shape of the PR 355
 * drift, and it fails silently — the wrong pairing still returns a coordinate
 * inside 0..1.
 */
type EditorTarget =
  /** `area` is `bodyAreaLabel`'s answer, which is nullable — the coordinate is
   *  the record, and the label is a default for the free-text column. */
  | { kind: 'new'; view: FrameViewValue; x: number; y: number; area: string | null }
  /** VoiceOver, and any path with no coordinate: the panel is named in `area`. */
  | { kind: 'unplaced'; area: string }
  | { kind: 'edit'; markId: string };

export function ConditionDiagramScreen() {
  const palette = useMobilePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  // FIXED (R3-2): this used to read a hard `1.4`, which no Settings text
  // size reaches until the ACCESSIBILITY sizes — XXXL measures ~1.35 — so the
  // footer stayed a single row while its three children grew a third wider
  // than the 402pt screen and `Done` rendered at x=399, a 3pt inert sliver.
  // `LARGE_TEXT_STACK_SCALE` (foundation.ts) carries the measurement.
  const stacked = fontScale >= LARGE_TEXT_STACK_SCALE;
  const params = useLocalSearchParams<{
    id: string;
    phase?: string;
    vehicleId?: string;
    tripId?: string;
    stopId?: string;
    movementId?: string;
  }>();
  const { getLoad, getTrip } = useApp();
  const phase: InspectionPhase =
    params.phase === 'Delivery' ? 'Delivery' : 'Pickup';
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
  const trip =
    parsedScope.kind === 'trip' ? getTrip(parsedScope.tripScope.tripId) : null;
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
  // The SAME input the camera guide uses, deliberately. A per-vehicle body type
  // here would draw one silhouette in the camera and another on the diagram for
  // the same car, and the driver would have no way to tell which one the BOL
  // prints. Coarse and consistent beats precise and divergent; §A.8's honesty
  // caption is what covers the coarseness.
  // BOTH, not `vehicleType ?? vehicleInfo`: the fallback only consulted the
  // free text when the type was absent entirely, and an explicit-but-unmatched
  // type shadowed the model name that actually identifies the car.
  const recognition = recognizeFrameBodyType(
    subject?.vehicleType,
    subject?.vehicleInfo
  );
  const bodyType = recognition.bodyType;
  const [session, setSession] = useState<DurableInspectionSession | null>(null);
  const [target, setTarget] = useState<EditorTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Re-read on focus, not just on mount: the driver leaves for the camera to
  // shoot a close-up and comes back, and the session that returns from that
  // trip is the one holding the new evidence.
  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (!subject) return () => undefined;
      loadSession(params.id, phase, vehicleId, subject.identity.tripScope)
        .then((stored) => {
          if (active) setSession(stored);
        })
        .catch((cause: unknown) => {
          if (!active) return;
          setMessage(
            cause instanceof Error
              ? cause.message
              : 'Saved condition marks could not be loaded.'
          );
        });
      return () => {
        active = false;
      };
    }, [params.id, phase, subject, vehicleId])
  );

  if (!subject) {
    return (
      <View style={[styles.screen, { backgroundColor: palette.canvas, padding: 16 }]}>
        <FieldAlert
          detail={
            parsedScope.kind === 'invalid'
              ? 'This Trip condition link is incomplete. Return to the stop and open the inspection again.'
              : 'This vehicle is not in the current Trip or load snapshot.'
          }
          title="Condition diagram unavailable"
          tone="danger"
        />
      </View>
    );
  }

  const marks = session ? liveConditionMarks(session) : [];
  const numbered = marks.map((mark, index) => ({
    id: mark.id,
    index: index + 1,
    view: mark.view,
    x: mark.x,
    y: mark.y,
  }));
  const unplaced = marks.filter((mark) => mark.view === null);
  const sheetState = conditionSheetState({
    signedAt: session?.signedAt ?? null,
    markCount: marks.length,
    photoCount: session?.evidence.length ?? 0,
    anchorEvidenceId: null,
  });
  // Every action-bar decision, made in the contract module. The screen renders
  // this and has no other source for any of it.
  const action = conditionActionModel({
    allRequiredAnglesCovered: session
      ? canProceedToSign(captureStateForSession(session))
      : false,
    liveMarks: marks.length,
    noDamageAt: session?.conditionNoDamageAt ?? null,
    // Re-read on focus with the rest of the session, which is what makes the
    // control COME BACK: the chips live on the capture step, so the driver
    // leaves this screen to clear one and the answer is recomputed when they
    // return — the same shape as the marks flow, and for the same reason.
    conditions: session?.conditions ?? [],
  });
  const editingMark =
    target?.kind === 'edit'
      ? marks.find((mark) => mark.id === target.markId) ?? null
      : null;
  const vin = subject.vin;
  const vinLast6 = subject.vinLast6;
  const identity = subject.vehicleInfo ?? subject.vehicleType ?? 'Vehicle';

  const applyDraft = async (draft: ConditionMarkDraft, addCloseUp: boolean) => {
    if (!session || !target) return;
    setBusy(true);
    setMessage(null);
    try {
      const placement: Pick<
        ConditionMarkInput,
        'area' | 'view' | 'x' | 'y' | 'anchorEvidenceId'
      > =
        target.kind === 'edit'
          ? {
              // Carried forward verbatim. An edit describes WHAT the mark is;
              // dropping the placement here would silently unplace a mark the
              // driver had already put on the car.
              area: editingMark?.area ?? null,
              view: editingMark?.view ?? null,
              x: editingMark?.x ?? null,
              y: editingMark?.y ?? null,
              anchorEvidenceId: editingMark?.anchorEvidenceId ?? null,
            }
          : target.kind === 'new'
            ? {
                area: target.area,
                view: target.view,
                x: target.x,
                y: target.y,
                anchorEvidenceId: anchorForView(session.evidence, target.view),
              }
            : {
                // All three or none. The panel is still named on the BOL through
                // the free-text area, so the record says where without claiming
                // a coordinate nobody placed.
                area: target.area,
                view: null,
                x: null,
                y: null,
                anchorEvidenceId: null,
              };
      const input: ConditionMarkInput = {
        code: draft.code,
        note: draft.note,
        ...placement,
      };
      const next =
        target.kind === 'edit'
          ? await replaceConditionMark(session, target.markId, input)
          : await enqueueConditionMark(session, input);
      setSession(next);
      // Read the id BACK from the session the repository returned. A sent mark
      // is superseded by an edit — the original is tombstoned and a replacement
      // minted — so a cached id here reaches `enqueuePhoto` as a mark that is no
      // longer there, and the driver is standing at the car when it refuses.
      const savedId = resolveSavedMarkId(
        liveConditionMarks(next),
        target.kind === 'edit' ? target.markId : null
      );
      const view = placement.view;
      setTarget(null);
      if (addCloseUp && savedId) {
        router.push(
          guidedInspectionCameraRoute(
            params.id,
            phase,
            view ? angleForFrameView(view) : 'front',
            vehicleId ?? undefined,
            savedId,
            subject.identity.tripScope ?? undefined
          ) as unknown as Href
        );
      }
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : 'The condition mark could not be saved.'
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    if (!session || target?.kind !== 'edit') return;
    const markId = target.markId;
    confirmDestructiveAction({
      confirmLabel: 'Remove',
      message:
        'This condition mark will be removed from the report for this vehicle.',
      onConfirm: () => {
        setTarget(null);
        void removeConditionMark(session, markId)
          .then(setSession)
          .catch((cause: unknown) =>
            setMessage(
              cause instanceof Error
                ? cause.message
                : 'The condition mark could not be removed.'
            )
          );
      },
      title: 'Remove this condition mark?',
    });
  };

  /**
   * The clean claim, behind a modal confirmation (OWNER RULING 3, 2026-08-16).
   *
   * The owner overruled "no dialog": this is a deliberate second act because it
   * is what goes on a legal document. The friction the button already carries —
   * it cannot be tapped until all eight required photos exist — is the first
   * gate, and this is the second.
   */
  const attest = () => {
    if (!session || !action.canAttest) return;
    confirmDeliberateAction({
      confirmLabel: NO_DAMAGE_CONFIRMATION.confirmLabel,
      message: NO_DAMAGE_CONFIRMATION.message,
      onConfirm: () => {
        setBusy(true);
        setMessage(null);
        void attestNoDamage(session)
          .then(setSession)
          .catch((cause: unknown) =>
            setMessage(
              cause instanceof Error
                ? cause.message
                : 'The condition report could not be saved.'
            )
          )
          .finally(() => setBusy(false));
      },
      title: NO_DAMAGE_CONFIRMATION.title,
    });
  };

  /**
   * The Done BUTTON is gated. Leaving is not, and that is deliberate.
   *
   * A driver who walks away with nothing stated is the exact case the owner
   * asked about, so Done refuses and says what it wants — a refusal satisfiable
   * on this very screen, which is what keeps it out of defect class C-26. But
   * the native back button and the edge-swipe stay open BY DESIGN. They are the
   * escape hatch: the real gate that matters is `canFinish`, which refuses the
   * SIGNATURE, and it is enforced where a driver cannot be trapped by it.
   *
   * DO NOT "harden" this by disabling the header back or the swipe gesture. A
   * screen a driver cannot leave, on a phone in a customer's hand, converts a
   * soft prompt into a trap — and the one state with no satisfier here is
   * missing photos, whose remedy is the camera, which is BEHIND that back
   * button. See the note on this route in `app/_layout.tsx`.
   */
  const done = () => {
    if (!action.exitSatisfied) {
      setMessage(action.exitRefusal);
      return;
    }
    router.back();
  };

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <ScrollView
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic">
        <View style={styles.header}>
          <Text
            maxFontSizeMultiplier={1.8}
            style={[mobileTypography.sectionTitle, { color: palette.ink }]}>
            {identity}
          </Text>
          {vin || vinLast6 ? (
            <Text
              accessibilityLabel={
                vin
                  ? `VIN ${vin.split('').join(' ')}`
                  : `VIN ending ${vinLast6?.split('').join(' ')}`
              }
              maxFontSizeMultiplier={1.7}
              selectable
              style={[styles.vin, { color: palette.muted }]}>
              {vin ? `VIN ${vin}` : `VIN …${vinLast6}`}
            </Text>
          ) : null}
          {/* Said out loud, because the outline is a proxy for the vehicle and
              not proof of it. Withholding that from an adjuster is the asymmetry
              that gets an exhibit excluded. */}
          <Text
            maxFontSizeMultiplier={2}
            style={[styles.schematic, { color: palette.faint }]}>
            {recognition.recognized
              ? `${bodyTypeLabel(bodyType)} outline · schematic, not to scale`
              : 'Generic outline · body type not identified · schematic, not to scale'}
          </Text>
        </View>

        {message ? <FieldAlert detail={message} title="Condition marks" /> : null}
        {sheetState.refusal ? (
          <FieldAlert detail={sheetState.refusal} title="Locked" tone="info" />
        ) : null}
        {action.attestBlockedReason ? (
          <FieldAlert
            detail={action.attestBlockedReason}
            title="Reporting no damage"
            tone="info"
          />
        ) : null}

        {conditionPanels(bodyType).map((panel) => (
          <ConditionDiagramPanel
            bodyType={bodyType}
            disabled={sheetState.locked || busy}
            key={panel.view}
            marks={numbered}
            onAddUnplaced={() => setTarget({ kind: 'unplaced', area: panel.label })}
            onSelectMark={(markId) => setTarget({ kind: 'edit', markId })}
            onTap={(view, point) =>
              setTarget({
                kind: 'new',
                view,
                x: point.x,
                y: point.y,
                area: bodyAreaLabel(view, point.x, point.y),
              })
            }
            panel={panel}
          />
        ))}

        {unplaced.length > 0 ? (
          <View style={styles.unplaced}>
            {/* D2-9: a section title, not a third uppercase eyebrow. */}
            <Text
              maxFontSizeMultiplier={1.7}
              style={[mobileTypography.sectionTitle, { color: palette.ink }]}>
              Marks without a point
            </Text>
            {/* Legacy odometer/keys/VIN marks and the VoiceOver path. Visible
                and editable, never orphaned. */}
            {unplaced.map((mark) => (
              <FieldAction
                key={mark.id}
                label={`${DAMAGE_CODES[mark.code]}${mark.area ? ` — ${mark.area}` : ''}`}
                onPress={() => setTarget({ kind: 'edit', markId: mark.id })}
                tone="secondary"
              />
            ))}
          </View>
        ) : null}
      </ScrollView>

      <View
        style={[
          styles.actionBar,
          stacked && styles.actionBarStacked,
          { backgroundColor: palette.surface, borderTopColor: palette.line },
        ]}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[mobileTypography.body, { color: palette.muted }]}>
          {action.attested
            ? 'No damage reported'
            : `${marks.length} condition mark${marks.length === 1 ? '' : 's'}`}
        </Text>
        {/* Never pre-selected and never primary-styled: the clean claim is the
            one control on this screen that asserts something about the vehicle
            rather than recording something the driver saw. */}
        {marks.length === 0 && !action.attested ? (
          <FieldAction
            disabled={!action.canAttest || busy}
            haptic="selection"
            label="No damage found"
            onPress={attest}
            tone="secondary"
          />
        ) : null}
        <FieldAction haptic="confirmation" label="Done" onPress={done} />
      </View>

      {target ? (
        <ConditionMarkEditor
          area={
            target.kind === 'edit'
              ? editingMark?.area ?? null
              : target.area
          }
          busy={busy}
          canAddCloseUp={sheetState.canAddCloseUp}
          closeUpNotice={
            sheetState.canAddCloseUp
              ? null
              : 'This vehicle is at its photo limit; the mark is still saved.'
          }
          editing={target.kind === 'edit'}
          initialCode={editingMark?.code ?? null}
          initialNote={editingMark?.note ?? ''}
          key={target.kind === 'edit' ? target.markId : 'new'}
          locked={sheetState.locked}
          onAddCloseUp={(draft) => void applyDraft(draft, true)}
          onCancel={() => setTarget(null)}
          onRemove={remove}
          onSave={(draft) => void applyDraft(draft, false)}
          refusal={sheetState.refusal}
        />
      ) : null}
    </View>
  );
}

/**
 * "SUV" is an acronym, not a capitalized word — `textTransform: 'capitalize'`
 * on the caption below used to title-case the WHOLE sentence instead ("Suv
 * Outline · Schematic, Not To Scale", M-29). The other three body types
 * (`sedan`/`pickup`/`van`) are ordinary words and stay lowercase.
 */
function bodyTypeLabel(bodyType: FrameBodyType): string {
  return bodyType === 'suv' ? 'SUV' : bodyType;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    gap: mobileLayout.sectionGap,
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 16,
    paddingBottom: mobileLayout.bottomClearance,
  },
  header: { gap: 4 },
  vin: { ...mobileTypography.label },
  // M-29: no `textTransform` at all now — the sentence is authored in the
  // case it should render in, and `bodyTypeLabel` handles the one acronym.
  schematic: { ...mobileTypography.body },
  unplaced: { gap: 8 },
  actionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // Deliberately no `flexWrap` and no `flexShrink` on the children. Both
    // were tried while fixing R3-2 and both MEASURED worse at the default
    // text size, where this row has always fitted exactly (`Done` at
    // x=314.3-385.7 on `smoke-0908/driver__condition-marker__light.png`):
    // `wrap` makes Yoga lay each child out at its intrinsic width and break
    // lines, which dropped `Done` onto a second row; `flexShrink` on the
    // status Text took six more points off it and broke "0 condition marks"
    // into two lines. Neither buys anything the `stacked` switch above does
    // not already cover, and both change the default render.
    // No row `gap` either (R3-2 residual): with `gap: 12` the children asked
    // for 381.7pt of a 370pt box at the DEFAULT size and `Done` painted at
    // 397.7, 4.3pt from the screen edge. `space-between` separates them out
    // of the slack instead; the stacked variant keeps its 12pt. Measured in
    // `condition-diagram-screen.guard.test.ts` and `XXXL-sweep.md`.
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderCurve: 'continuous',
    borderTopLeftRadius: mobileRadius.control,
    borderTopRightRadius: mobileRadius.control,
  },
  actionBarStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
});
