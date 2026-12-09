import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAction,
  FieldAlert,
  FieldPressable,
  FieldScreen,
  StatusIndicator,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import { EmptyState } from '@/design/empty-state';
import { formatDateUTC } from '@/domain/format';
import { useScreenFocused } from '@/lib/use-screen-focused';
import type {
  PtiPriorDisposition,
  PtiPriorDispositionEntry,
  PtiSeverity,
  PtiType,
} from '@/pti/pti-domain';
import {
  carryForwardAnswers,
  certificationLine,
  priorDefectOnTodaysChecklist,
  severityWord,
  type PtiPriorDefectLike,
} from '@/pti/pti-zone-contract';
import { saveDraftPriorReview } from '@/pti/pti-repository';
import type { PtiEquipmentOption } from '@/pti/pti-schemas';
import { usePtiDraft } from '@/pti/use-pti-draft';
import { PtiShiftDayConflict } from './pti-shift-day-conflict';
import { usePtiToday } from '@/pti/use-pti';
import { ptiChecklistRoute, ptiSuccessRoute } from '@/navigation/routes';

const DISPOSITIONS: { value: PtiPriorDisposition; label: string }[] = [
  { value: 'Confirmed', label: 'Confirm' },
  { value: 'StillPresent', label: 'Still present' },
];

/**
 * THE 396.13(b) GATE — its own screen, not a checklist row.
 *
 * What shipped before was `prior_dvir`, a self-attested Pass/Fail buried in
 * the "Emergency Kit" section: the driver certified reviewing a report the app
 * never showed them. 396.13(b)-(c) requires the driver to review the last
 * report and to sign an acknowledgement of the carrier's certification, so the
 * deciding facts — the defect, the driver's note, and whether the SHOP
 * certified it repaired — have to be on this screen (C-18).
 *
 * The driver may never clear a defect: only the carrier certifies
 * (396.11(a)(3)), and Fleetio's rule is the same — "Passing an Inspection Item
 * with an open Issue does not resolve the Issue." "Confirm" means "I have read
 * the carrier's disposition"; "Still present" carries the defect into today's
 * walk as a pre-filled Fail.
 */
export function PtiPriorReportScreen({ type }: { type: PtiType }) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const todayQuery = usePtiToday();
  // `autoStartSingle` is NOT optional here: the gate is reached BEFORE the
  // walk, so on a single-rig shift there is no draft yet and nothing else
  // would ever mint one — the screen would sit on "Loading the last report…"
  // for the life of the install (measured on the Simulator, 2026-09-09). It is
  // the screen's LIVE focus, not `true`, for both options: this screen too
  // stays mounted under the rest of the flow, and a constant minted a phantom
  // draft the instant the acknowledged one was retired (D-2026-0910-2) and
  // would judge a draft the driver is busy with elsewhere (D-2026-0910-3).
  // `replaceAbandoned` for the same reason as the walk: an empty draft from a
  // previous shift day is replaced, one holding work is put to the driver
  // (D-2026-0910-1).
  const focused = useScreenFocused();
  const {
    continueAsToday,
    draft,
    equipmentOptions,
    ready,
    shiftDayConflict,
    startOver,
    template,
    todayLoading,
  } = usePtiDraft(type, { autoStartSingle: focused, replaceAbandoned: focused });
  const [dispositions, setDispositions] = useState<
    Record<string, PtiPriorDisposition>
  >({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const option = useMemo(
    () =>
      matchOption(
        todayQuery.data?.data.equipmentOptions ?? [],
        draft?.truckId ?? null,
      ),
    [draft?.truckId, todayQuery.data],
  );
  const prior = option?.lastInspection ?? null;
  const defects: PtiPriorDefectLike[] = prior?.defects ?? [];

  useEffect(() => {
    if (draft?.completedAt) router.replace(ptiSuccessRoute(type));
  }, [draft?.completedAt, router, type]);

  // A shift with no rig, or with more than one, cannot start a draft here —
  // choosing the rig belongs to the walk, which redirects straight back into
  // this gate once a rig is picked and the server still says `reviewRequired`.
  // Without this the same "Loading…" dead end returns for multi-rig drivers.
  useEffect(() => {
    if (!todayLoading && !draft && equipmentOptions.length !== 1) {
      router.replace(ptiChecklistRoute(type));
    }
  }, [draft, equipmentOptions.length, router, todayLoading, type]);

  // Already certified on this draft (a relaunch, a Back tap): the gate is
  // satisfied and re-asking would let a second answer overwrite the first.
  useEffect(() => {
    if (draft && draft.priorReview !== null) {
      router.replace(ptiChecklistRoute(type));
    }
  }, [draft, router, type]);

  // A draft from a previous shift day that holds work: the driver decides
  // before the gate asks them to certify anything onto it — and before the
  // template guard, which would otherwise hide the only way out of a draft
  // whose template the server no longer serves (review R1).
  if (shiftDayConflict) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <PtiShiftDayConflict
          conflict={shiftDayConflict}
          onContinue={continueAsToday}
          onStartOver={startOver}
        />
      </FieldScreen>
    );
  }

  if (!ready || !draft || !template) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <Text maxFontSizeMultiplier={1.8} style={{ color: palette.muted }}>
          Loading the last report…
        </Text>
      </FieldScreen>
    );
  }

  // F2: a defect whose item v2 no longer has cannot be carried forward — there
  // is no row for it to land on, and a `StillPresent` the submission cannot
  // satisfy makes the server refuse the WHOLE signed inspection. Its
  // disposition is FIXED at Confirmed, not merely defaulted, so a stale entry
  // in local state can never re-open it.
  const carriable = (defect: PtiPriorDefectLike): boolean =>
    priorDefectOnTodaysChecklist(defect, template);
  const dispositionOf = (defect: PtiPriorDefectLike): PtiPriorDisposition =>
    carriable(defect) ? (dispositions[defect.id] ?? 'Confirmed') : 'Confirmed';

  const start = async () => {
    setError(null);
    setSaving(true);
    try {
      // `sectionKey`/`itemKey` ride along in the DRAFT (never on the wire) so
      // the submit can re-derive this choice from the answers the driver goes
      // on to make in the walk — see `resolvePriorReviewForSubmission` (F3).
      const entries: PtiPriorDispositionEntry[] = defects.map((defect) => ({
        defectId: defect.id,
        disposition: dispositionOf(defect),
        sectionKey: defect.sectionKey,
        itemKey: defect.itemKey,
      }));
      await saveDraftPriorReview(
        draft,
        { inspectionId: prior?.id ?? '', dispositions: entries },
        carryForwardAnswers({
          template,
          defects,
          dispositions: entries,
          answers: draft.answers,
        }),
      );
      router.replace(ptiChecklistRoute(type));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not save your review of the last report.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <View style={styles.identity}>
        <Text
          maxFontSizeMultiplier={1.6}
          style={[styles.identityValue, { color: palette.ink }]}>
          {draft.equipmentLabel ?? 'Assigned equipment'}
        </Text>
        {prior ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.identityMeta, { color: palette.muted }]}>
            {prior.type === 'PreTrip' ? 'Pre-trip' : 'Post-trip'} ·{' '}
            {formatDateUTC(prior.shiftDate, 'recent shift')} · {prior.driverName}
          </Text>
        ) : null}
      </View>

      {error ? (
        <FieldAlert detail={error} title="Can't start yet" tone="danger" />
      ) : null}

      {defects.length === 0 ? (
        <EmptyState
          detail="Nothing was reported on the last inspection of this rig."
          title="No defects to review"
        />
      ) : (
        <View style={styles.rows}>
          {defects.map((defect, index) => (
            <PriorDefectRow
              accessibilityLayout={accessibilityLayout}
              carriable={carriable(defect)}
              defect={defect}
              disposition={dispositionOf(defect)}
              isLast={index === defects.length - 1}
              key={defect.id}
              onChange={(next) => {
                void triggerFieldHaptic('selection');
                setDispositions((current) => ({ ...current, [defect.id]: next }));
              }}
            />
          ))}
        </View>
      )}

      <FieldAction
        disabled={saving}
        haptic="confirmation"
        label={
          saving
            ? 'Saving your review…'
            : 'I reviewed this report — start inspection'
        }
        onPress={() => void start()}
      />
    </FieldScreen>
  );
}

function PriorDefectRow({
  accessibilityLayout,
  carriable,
  defect,
  disposition,
  isLast,
  onChange,
}: {
  accessibilityLayout: boolean;
  /** False when today's checklist has no row this defect could land on — the
   *  row becomes read-only rather than offering a promise it cannot keep. */
  carriable: boolean;
  defect: PtiPriorDefectLike;
  disposition: PtiPriorDisposition;
  isLast: boolean;
  onChange: (disposition: PtiPriorDisposition) => void;
}) {
  const palette = useMobilePalette();
  return (
    <View
      style={[
        styles.row,
        !isLast && {
          borderBottomColor: palette.line,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}>
      <Text
        maxFontSizeMultiplier={1.6}
        style={[styles.rowTitle, { color: palette.ink }]}>
        {defect.label}
      </Text>
      <StatusIndicator
        label={severityWord(defect.severity)}
        tone={severityTone(defect.severity)}
      />
      {defect.note ? (
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.rowMeta, { color: palette.muted }]}>
          “{defect.note}”
        </Text>
      ) : null}
      {/* C-18: the carrier's certification is the deciding fact. A driver
          cannot judge "still present?" without knowing whether the shop ever
          touched it, and withholding it here would be the same defect the
          buried `prior_dvir` row was. */}
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.rowMeta, { color: palette.muted }]}>
        {certificationLine(defect)}
      </Text>
      {!carriable ? (
        // Read-only, and it says WHY (C-18): the driver keeps the whole record
        // in front of them — this is still a defect the carrier owns — they
        // simply have no row on today's walk to carry it into.
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.rowMeta, { color: palette.muted }]}
          testID={`pti-prior-${defect.id}-not-on-checklist`}>
          Not on today’s checklist — the carrier still owns this repair.
        </Text>
      ) : (
        <View
          style={[
            styles.segmentGroup,
            { borderColor: palette.line },
            accessibilityLayout && styles.segmentGroupAccessibility,
          ]}>
          {DISPOSITIONS.map((option, index) => {
            const selected = disposition === option.value;
            return (
              <FieldPressable
                accessibilityLabel={`${defect.label}: ${option.label}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                key={option.value}
                onPress={() => onChange(option.value)}
                restColor={selected ? palette.selectedChip : palette.surfaceMuted}
                style={[
                  styles.segment,
                  accessibilityLayout && styles.segmentAccessibility,
                  index > 0 &&
                    !accessibilityLayout && {
                      borderLeftColor: palette.line,
                      borderLeftWidth: StyleSheet.hairlineWidth,
                    },
                  index > 0 &&
                    accessibilityLayout && {
                      borderTopColor: palette.line,
                      borderTopWidth: StyleSheet.hairlineWidth,
                    },
                ]}
                testID={`pti-prior-${defect.id}-${option.value}`}>
                <Text
                  maxFontSizeMultiplier={1.6}
                  style={[
                    styles.segmentText,
                    { color: selected ? palette.onSelectedChip : palette.muted },
                  ]}>
                  {option.label}
                </Text>
              </FieldPressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function severityTone(severity: PtiSeverity): 'neutral' | 'warning' | 'danger' {
  if (severity === 'OutOfService') return 'danger';
  if (severity === 'NeedsRepair') return 'warning';
  return 'neutral';
}

function matchOption(
  options: readonly PtiEquipmentOption[],
  truckId: string | null,
): PtiEquipmentOption | null {
  if (options.length === 0) return null;
  if (!truckId) return options.length === 1 ? options[0] : null;
  return options.find((option) => option.truckId === truckId) ?? null;
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  identity: { gap: 3 },
  identityValue: { ...mobileTypography.title },
  identityMeta: { ...mobileTypography.meta },
  rows: { gap: 0 },
  row: { paddingVertical: mobileSpacing[4], gap: 7 },
  rowTitle: { ...mobileTypography.rowTitle },
  rowMeta: { ...mobileTypography.meta },
  segmentGroup: {
    flexDirection: 'row',
    marginTop: 3,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  segmentGroupAccessibility: { flexDirection: 'column' },
  segment: {
    flex: 1,
    minHeight: mobileLayout.minimumTouchTarget,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentAccessibility: { flex: undefined, alignSelf: 'stretch' },
  segmentText: { textAlign: 'center', ...mobileTypography.label },
});
