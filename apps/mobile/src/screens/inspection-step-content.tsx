import type { Dispatch, RefObject, SetStateAction } from 'react';
import { Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import type { CaptureProgress, CaptureStep } from '@billingclerk/core/capture-flow';
import {
  DAMAGE_CODES,
  PHOTO_ANGLE_LABELS,
  type PhotoAngle,
} from '@billingclerk/shared/inspection-shared';
import type { FrameBodyType } from '@billingclerk/shared/vehicle-frames-paths';
import {
  ActionRow,
  CameraEvidenceCapture,
  ChoiceChipGroup,
  confirmDestructiveAction,
  containerFor,
  FieldPressable,
  FieldTextInput,
  SectionHeader,
  SignatureField,
  StoredSignature,
  triggerFieldHaptic,
  type SignatureFieldHandle,
} from '@/design';
import { platformDeviceName } from '@/lib/platform-copy';
import { ConditionDiagramPanel } from '@/design/inspection/condition-diagram-panel';
import { conditionPanels } from '@/inspection/condition-diagram-contract';
import {
  REQUIRED_PHOTO_COUNT,
  requiredPhotoCoverage,
  reviewConditionClaim,
  reviewConditionClaimLine,
  reviewSummaryLine,
} from '@/inspection/inspection-review-contract';
import { CONDITIONS } from '@/inspection/options';
import {
  liveConditionMarks,
  type DurableInspectionSession,
  type InspectionPhase,
} from '@/inspection/repository';
import { InspectionOdometerField } from './inspection-odometer-field';
import { EvidenceReviewGrid } from './inspection-review-evidence-grid';
import {
  inspectionStyles as styles,
  type InspectionPalette,
} from './inspection-screen.styles';

const SIGNER_SAVE_FAILED = 'Signer name could not be saved yet. Keep typing; it is retried with the next keystroke.';

export function InspectionStepContent({
  accessibilityLayout,
  bodyType,
  cameraAngle,
  capturePhoto,
  driverRef,
  openCamera,
  onDriverInk,
  onSignerInk,
  openCondition,
  palette,
  persist,
  phase,
  progress,
  removeMark,
  session,
  setMessage,
  setSignerName,
  signerName,
  signerRef,
  signWarning,
  step,
  syncedCount,
}: {
  accessibilityLayout: boolean;
  /** The SAME recognition the camera guide and the full diagram screen use
   *  (both keyed off the load, never a per-vehicle field) — see the
   *  read-only diagram composed into the review step below. */
  bodyType: FrameBodyType;
  cameraAngle: PhotoAngle;
  capturePhoto: (uri: string) => Promise<void>;
  driverRef: RefObject<SignatureFieldHandle | null>;
  /** D2-7: the sign step's primary is disabled until a signature exists, and
   *  `SignatureFieldHandle.hasInk()` is a ref read — invisible to React. The
   *  pad reports the empty↔drawn transition so the footer can re-render. */
  onDriverInk: (hasInk: boolean) => void;
  onSignerInk: (hasInk: boolean) => void;
  openCamera: (angle: PhotoAngle) => void;
  /** The whole-vehicle condition diagram — a surface of its own, not a step. */
  openCondition: () => void;
  palette: InspectionPalette;
  persist: (patch: Partial<DurableInspectionSession>) => Promise<DurableInspectionSession>;
  phase: InspectionPhase;
  progress: CaptureProgress;
  removeMark: (id: string) => Promise<void>;
  session: DurableInspectionSession;
  setMessage: Dispatch<SetStateAction<string | null>>;
  setSignerName: (value: string) => void;
  signerName: string;
  signerRef: RefObject<SignatureFieldHandle | null>;
  signWarning: string | null;
  step: CaptureStep;
  syncedCount: number;
}) {
  if (step === 'photos') {
    return (
      <View style={styles.section}>
        <Text maxFontSizeMultiplier={1.6} style={[styles.sectionLabel, { color: palette.ink }]}>
          Required photos
        </Text>
        {/* D2-12: the progress instrument is a progress instrument. It used to
            open with "Capture every required view. Each photo is saved on this
            iPhone before sync." — an instruction over a numbered grid that
            already says which views, and a sync sentence repeated in the fold
            line directly beneath it and again in the banner above. One sync
            line per screen now, and it lives in the footer status. */}
        <View style={[styles.walkaround, { backgroundColor: palette.instrumentDeep }]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.cardTitle, { color: palette.instrumentInk }]}>
            {progress.label}
          </Text>
          <View style={[styles.progressTrack, { backgroundColor: palette.line }]}>
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: palette.action,
                  width: `${progress.ratio * 100}%`,
                },
              ]}
            />
          </View>
        </View>

        <View style={styles.angleGrid}>
          {(Object.entries(PHOTO_ANGLE_LABELS) as [PhotoAngle, string][]).map(
            ([angle, label], index) => {
              const evidenceItem = session.evidence.find((item) => item.angle === angle);
              // Captured and synced are different facts (M-28): green is the
              // TERMINAL-good signal, reserved for evidence the office has
              // actually received. A photo sitting in this phone's outbox is
              // real progress — it earns the check glyph — but not yet the
              // green tile that used to be drawn for both alike.
              const captured = Boolean(evidenceItem);
              const synced = evidenceItem?.status === 'done';
              const selected = cameraAngle === angle;
              return (
                <FieldPressable
                  accessibilityLabel={`${label} photo${
                    synced ? ', synced' : captured ? ', captured' : ''
                  }`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  key={angle}
                  onPress={() => openCamera(angle)}
                  restColor={
                    selected
                      ? palette.selectedChip
                      : synced
                        ? palette.successSoft
                        : palette.surfaceMuted
                  }
                  style={[styles.angle, accessibilityLayout && styles.angleAccessibility]}>
                  <View
                    style={[
                      styles.angleOrder,
                      {
                        backgroundColor: synced
                          ? palette.success
                          : captured
                            ? palette.ink
                            : selected
                              ? palette.action
                              : palette.canvas,
                      },
                    ]}>
                    <Text
                      maxFontSizeMultiplier={1.6}
                      style={[
                        styles.angleOrderText,
                        {
                          color:
                            synced || captured || selected
                              ? palette.instrumentInk
                              : palette.muted,
                        },
                      ]}>
                      {captured ? '✓' : index + 1}
                    </Text>
                  </View>
                  <Text
                    maxFontSizeMultiplier={1.8}
                    style={[
                      styles.angleText,
                      { color: selected ? palette.onSelectedChip : palette.ink },
                    ]}>
                    {label}
                  </Text>
                  {/* D2-4: ONE mark per state. Every completed tile used to draw
                      the check twice — once in the leading circle, once here —
                      so "captured" shouted at double weight and "synced", the
                      state that actually differs, had no room left to say so.
                      The circle owns "captured"; this slot is the cloud glyph
                      for synced, the camera for an empty slot, and NOTHING for
                      a captured-but-unsent photo the circle already marked. */}
                  {synced ? (
                    <SymbolView
                      name="checkmark.icloud.fill"
                      tintColor={palette.success}
                      size={16}
                    />
                  ) : captured ? null : (
                    <SymbolView
                      name="camera"
                      tintColor={selected ? palette.instrumentDeepMuted : palette.faint}
                      size={16}
                    />
                  )}
                </FieldPressable>
              );
            }
          )}
        </View>

        <CameraEvidenceCapture
          accessibilityLayout={accessibilityLayout}
          label={PHOTO_ANGLE_LABELS[cameraAngle]}
          onCaptured={capturePhoto}
          palette={palette}
        />

        {/* A persistent secondary action, never a prompt and never a step: a
            clean vehicle must not be walked through a damage form, so nothing
            here asks the driver whether the car is damaged.

            D2-5(b): this was a gray-filled 20-radius slab with a chevron — a
            fourth container grammar on a screen that already had three. It is
            the shared `ActionRow` now: a flat row on the canvas with a
            hairline, which is what every other secondary action in the app is. */}
        <ActionRow
          onPress={() => {
            void triggerFieldHaptic('selection');
            openCondition();
          }}
          title="Mark vehicle condition"
        />

        <View style={[styles.fieldCard, { backgroundColor: palette.surface }]}>
          <InspectionOdometerField
            persist={persist}
            session={session}
            setMessage={setMessage}
          />
        </View>

        {/* D2-5(c): "Conditions" is a SECTION heading, and it used to live
            inside the odometer's card — so one card held a form field and the
            header for the content after it, and the chips below floated with
            no owner. The header is on the canvas now, where section headers go. */}
        <SectionHeader accessibilityLayout={accessibilityLayout} title="Conditions" />
        <ChoiceChipGroup
          label="Inspection conditions"
          onChange={(conditions) => {
            void persist({ conditions }).catch((cause: unknown) =>
              setMessage(
                cause instanceof Error
                  ? cause.message
                  : 'Inspection conditions could not be saved.'
              )
            );
          }}
          options={CONDITIONS}
          values={session.conditions}
        />
      </View>
    );
  }

  if (step === 'review') {
    // Derived from the live rows, never from session.damageCount — a counter
    // beside the list it counts drifts, and this number is the driver's claim
    // about the vehicle.
    const marks = liveConditionMarks(session);
    const markCount = marks.length;
    // Signed evidence is immutable. Gated on signedAt alone: finishQueuedAt is
    // never cleared and there is no un-finish path, so gating on it would refuse
    // the driver who taps Finish and then spots a cracked headlamp.
    const locked = session.signedAt !== null;
    // Every marker's coordinate space, name and printed number — the SAME
    // shape `condition-diagram-screen.tsx` builds from the same source, and
    // for the same reason (the tap catcher and the marker both resolve
    // against `panel`'s own rect; a screen-level shared size is the PR 355
    // defect in structural form).
    const numberedMarks = marks.map((mark, index) => ({
      id: mark.id,
      index: index + 1,
      view: mark.view,
      x: mark.x,
      y: mark.y,
    }));
    const summary = reviewSummaryLine({
      // Required slots COVERED, not a raw row count (M-26) — a re-pick that
      // left a superseded original in `session.evidence` must not inflate
      // the driver-facing tally past the 8 the checklist actually asks for.
      photoCount: requiredPhotoCoverage(session.evidence),
      photoTotal: REQUIRED_PHOTO_COUNT,
      markCount,
      syncedCount,
      signWarning,
    });
    // D2-7: `session.conditions` is the third argument now, so a ticked
    // visibility chip is read as the STATEMENT the S2 ruling says it is
    // (RELEASE_SOURCE_PIN_LOG, 2026-08-16). Before this, a driver who had
    // honestly marked "Dirty vehicle" was told "Confirm this vehicle's
    // condition." in amber — and then let through anyway.
    const claimLine = reviewConditionClaimLine(
      reviewConditionClaim(markCount, session.conditionNoDamageAt, session.conditions),
      session.conditions
    );
    return (
      <View style={styles.section}>
        {/* Panel round-2 (P5): the pre-signature cue has to be seen before a
            driver scrolls, so these two flat lines sit FIRST — directly under
            the stepper/sync row the parent screen renders above this content
            — ahead of the "Evidence review" section title and the diagram stack.
            The one flat line that replaced the lavender "Evidence before
            signature" card: a dot + one sentence. Amber only while
            `signWarning` genuinely blocks the signature — the counts
            themselves are informational, not a verdict (see
            `reviewSummaryLine`). */}
        <View
          accessibilityRole={summary.tone === 'attention' ? 'alert' : undefined}
          style={styles.summaryLine}>
          <View
            style={[
              styles.summaryDot,
              { backgroundColor: summary.tone === 'attention' ? palette.warning : palette.muted },
            ]}
          />
          <Text maxFontSizeMultiplier={2} style={[styles.summaryText, { color: palette.muted }]}>
            {summary.text}
          </Text>
        </View>
        {claimLine ? (
          // FOUR honest states now, not three: silence, a clean claim, marks,
          // and a stated visibility limitation — see `reviewConditionClaim`.
          // Only silence is an attention state.
          <View
            accessibilityRole={claimLine.tone === 'attention' ? 'alert' : undefined}
            style={styles.summaryLine}>
            <View
              style={[
                styles.summaryDot,
                {
                  backgroundColor:
                    claimLine.tone === 'attention' ? palette.warning : palette.muted,
                },
              ]}
            />
            <Text
              maxFontSizeMultiplier={2}
              style={[
                styles.summaryText,
                { color: claimLine.tone === 'attention' ? palette.warning : palette.muted },
              ]}>
              {claimLine.text}
            </Text>
          </View>
        ) : null}

        {/* D2-3: "Evidence review" opened onto two EMPTY stock car outlines and
            pushed the eight real photos — the evidence — below the fold. The
            grid leads its own section now; the diagrams moved down under the
            heading that actually describes them. */}
        <Text maxFontSizeMultiplier={1.6} style={[styles.sectionLabel, { color: palette.ink }]}>
          Evidence review
        </Text>

        <EvidenceReviewGrid
          accessibilityLayout={accessibilityLayout}
          evidence={session.evidence}
          palette={palette}
        />

        <Text
          maxFontSizeMultiplier={1.6}
          style={[styles.sectionLabel, { color: palette.ink }]}>
          Condition marks
        </Text>
        {markCount === 0 ? (
          // One line, not two full-width empty panels. An unmarked diagram
          // shows nothing a driver can read; the sentence does.
          <Text
            maxFontSizeMultiplier={2}
            style={[styles.summaryText, { color: palette.muted }]}>
            No condition marks
          </Text>
        ) : (
          /* The condition diagram, composed UNMODIFIED from
             `condition-diagram-screen.tsx`'s own component (C-38: no style or
             layout inside `ConditionDiagramPanel` is touched here). `disabled`
             makes every panel read-only, so nothing here ever calls `onTap` —
             editing stays on the full diagram screen, reached through the row
             below. Marks are still drawn: this is presentation, not a stub. */
          <View style={styles.diagramGroup}>
            {conditionPanels(bodyType).map((panel) => (
              <ConditionDiagramPanel
                bodyType={bodyType}
                disabled
                key={panel.view}
                marks={numberedMarks}
                onAddUnplaced={() => {}}
                onSelectMark={() => {}}
                onTap={() => {}}
                panel={panel}
              />
            ))}
          </View>
        )}

        {/* The old damage step showed a COUNT and nothing else, so a mistap
            could be seen but never found. Each mark is listed with what it
            is and where, and — until the signature — removable. */}
        {marks.map((mark) => (
          <View
            key={mark.id}
            style={[styles.fieldCard, { backgroundColor: palette.surface }]}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.cardTitle, { color: palette.ink }]}>
              {DAMAGE_CODES[mark.code]}
              {mark.area ? ` — ${mark.area}` : ''}
            </Text>
            <Text
              maxFontSizeMultiplier={2}
              style={[styles.cardBody, { color: palette.muted }]}>
              {mark.note ??
                (mark.status === 'done'
                  ? 'Synced'
                  : `Saved on this ${platformDeviceName}`)}
            </Text>
            {locked ? null : (
              <FieldPressable
                accessibilityLabel={`Remove ${DAMAGE_CODES[mark.code]}${
                  mark.area ? ` at ${mark.area}` : ''
                }`}
                accessibilityRole="button"
                onPress={() =>
                  confirmDestructiveAction({
                    confirmLabel: 'Remove',
                    message:
                      'This condition mark will be removed from the report for this vehicle.',
                    onConfirm: () => void removeMark(mark.id),
                    title: 'Remove this condition mark?',
                  })
                }
                style={styles.removeMark}>
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.removeMarkText, { color: palette.dangerInk }]}>
                  Remove
                </Text>
              </FieldPressable>
            )}
          </View>
        ))}
        {locked && markCount > 0 ? (
          <Text
            maxFontSizeMultiplier={2}
            style={[styles.cardBody, { color: palette.muted }]}>
            Annotation is locked with the signed evidence.
          </Text>
        ) : null}

        {locked ? null : (
          // Reachable from review as well as from capture: the walk-around that
          // finds the third dent is the one the driver does while checking
          // their own evidence, and the diagram is where a mark can be moved,
          // re-typed or removed rather than only counted.
          <ActionRow
            onPress={() => {
              void triggerFieldHaptic('selection');
              openCondition();
            }}
            title={markCount > 0 ? 'Review condition diagram' : 'Mark vehicle condition'}
          />
        )}

        {/* Rehomed from the deleted damage step, which was the ONLY editor of
            session.comments anywhere in the app — and comments is still on the
            wire (comments on Pickup, exception on Delivery). Deleting that step
            without moving this would have made a live server field unwritable. */}
        <FieldTextInput
          accessibilityLabel="Inspection notes"
          label="Inspection notes"
          multiline
          onChangeText={(comments) => {
            void persist({ comments }).catch((cause: unknown) =>
              setMessage(
                cause instanceof Error ? cause.message : 'Inspection notes could not be saved.'
              )
            );
          }}
          placeholder="Access limits, notable condition, or exception"
          value={session.comments ?? ''}
        />
      </View>
    );
  }

  // containerFor, not a hand-picked actionSoft(blue)+warning(amber) pair
  // (S3): missing evidence is a genuine amber exception.
  const warningSignal = containerFor(palette, 'warning');
  return (
    <View style={styles.section}>
      <Text maxFontSizeMultiplier={1.6} style={[styles.sectionLabel, { color: palette.ink }]}>
        Legal handoff
      </Text>
      {signWarning ? (
        <View
          accessibilityRole="alert"
          style={[styles.reviewSummary, { backgroundColor: warningSignal.fill }]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.cardTitle, { color: warningSignal.ink }]}>
            Evidence required
          </Text>
          <Text maxFontSizeMultiplier={2} style={[styles.cardBody, { color: warningSignal.ink }]}>
            {signWarning}
          </Text>
        </View>
      ) : null}
      {/* D2-11: no wrapper card. The name field used to be a bordered input
          inside a white card while the signature pad below was a bare label
          over its own card — two form grammars on one legal screen. Both are
          a label on the canvas over a `control`-radius surface now. */}
      <FieldTextInput
        accessibilityLabel="Signer full name"
        autoCapitalize="words"
        label={phase === 'Pickup' ? 'Consignor full name' : 'Consignee full name'}
        onChangeText={(value) => {
            // Same durable-per-keystroke idiom as odometer/conditions/comments
            // (see `inspection-odometer-field.tsx`): local state paints
            // immediately, `persist` writes it to disk on the same tick so a
            // kill on the sign step does not lose the typed name.
            // `finish-contract.ts` still trims and validates before it stamps
            // `finishQueuedAt` — this only closes the gap before that point.
          setSignerName(value);
          void persist({ signerName: value }).then(
            () =>
              // A later keystroke's write repaired the store: retract the
              // failure this field posted, and only that one.
              setMessage((current) => (current === SIGNER_SAVE_FAILED ? null : current)),
            () => setMessage(SIGNER_SAVE_FAILED)
          );
        }}
        placeholder="Full legal name"
        value={signerName}
      />
      {session.signatures[phase === 'Pickup' ? 'consignor' : 'consignee'] ? (
        <StoredSignature
          imageUri={session.signatures[phase === 'Pickup' ? 'consignor' : 'consignee']}
          label={`${phase === 'Pickup' ? 'Consignor' : 'Consignee'} signature`}
          signedAt={session.signedAt}
        />
      ) : (
        <SignatureField
          label={phase === 'Pickup' ? 'Consignor signature' : 'Consignee signature'}
          onInkChange={onSignerInk}
          palette={palette}
          ref={signerRef}
        />
      )}
      {phase === 'Pickup' ? (
        session.signatures.driver ? (
          <StoredSignature
            imageUri={session.signatures.driver}
            label="Driver signature"
            signedAt={session.signedAt}
          />
        ) : (
          <SignatureField
            label="Driver signature"
            onInkChange={onDriverInk}
            palette={palette}
            ref={driverRef}
          />
        )
      ) : null}
      <Text maxFontSizeMultiplier={2} style={[styles.consent, { color: palette.muted }]}>
        By finishing, the signer confirms the vehicle condition and evidence shown above.
        Signatures and server timestamps become immutable legal evidence.
      </Text>
    </View>
  );
}
