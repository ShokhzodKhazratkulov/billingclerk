import { replacePtiPhoto } from '@/pti/pti-evidence';
import { missingPtiPhotoKeys } from '@/pti/pti-photo-policy';
import { useEffect, useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SymbolView } from '@/components/symbol-view';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldAction,
  FieldAlert,
  FieldPressable,
  FieldScreen,
  ScreenIdentityHeader,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { formatDate } from '@/domain/format';
import { useScreenFocused } from '@/lib/use-screen-focused';
import {
  answerKey,
  blockingAnswerKeys,
  canSubmitChecklist,
  type PtiAnswer,
  type PtiType,
} from '@/pti/pti-domain';
import {
  buildPtiZones,
  ptiZoneState,
  walkPrimaryLabel,
  zoneSkipLabel,
  zoneStepperAccessibilityLabel,
  zoneStepperLabel,
  clearZoneAnswers,
  notApplicableZoneAnswers,
} from '@/pti/pti-zone-contract';
import {
  enqueuePtiPhoto,
  removePtiPhoto,
  recordDraftZoneTiming,
  saveDraftAnswer,
  saveDraftAnswers,
} from '@/pti/pti-repository';
import type { PtiEquipmentOption } from '@/pti/pti-schemas';
import { usePtiDraft } from '@/pti/use-pti-draft';
import { PtiShiftDayConflict } from './pti-shift-day-conflict';
import { usePtiToday } from '@/pti/use-pti';
import {
  ptiPriorReportRoute,
  ptiReviewRoute,
  ptiSuccessRoute,
} from '@/navigation/routes';
import { PtiDefectSheet } from './pti-defect-sheet';
import { PtiItemRow } from './pti-item-row';
import { PtiZoneArtwork } from '@/design/pti/pti-artwork';

/**
 * THE WALK — one screen for the whole inspection, replacing the chip rail and
 * its ten pages.
 *
 * The rebuild is exception-based (49 CFR 396.11(a)(2)(i); FMCSA's 2014 rule
 * measured 95% of DVIRs as defect-free): the driver's default act is ONE
 * primary per zone, not a Pass tap per row. Rows exist to report what is
 * wrong. That keeps the server's totality rule intact — "All clear" expands
 * to Pass over every untouched item through `confirmSectionClear`, so
 * `PtiItemResult` still stores the full DOT-defensible grid and no wire change
 * was needed for answers.
 *
 * Two template generations render here for one release (C-65): v2 sections
 * carry `walkOrder` + `help`, v1's ten do not. `buildPtiZones` handles both;
 * neither is a second code path on this screen.
 */
export function PtiWalkScreen({ type }: { type: PtiType }) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const todayQuery = usePtiToday();
  // The screen's LIVE focus for BOTH options, never `true`: this screen stays
  // mounted under review → sign → success, and a constant minted a phantom
  // draft the instant the acknowledged one was retired (D-2026-0910-2) — and
  // would have let this blurred instance judge the draft the driver was busy
  // signing (D-2026-0910-3). `replaceAbandoned` because this is where a driver
  // arrives to inspect TODAY's rig: an empty draft from a previous day is
  // replaced, one holding work is put to them (D-2026-0910-1).
  const focused = useScreenFocused();
  const {
    alreadyCompletedOnServer,
    continueAsToday,
    draft,
    equipmentOptions,
    ready,
    requireDefectPhoto,
    shiftDayConflict,
    startOver,
    startWithEquipment,
    template,
    todayError,
    todayLoading,
  } = usePtiDraft(type, { autoStartSingle: focused, replaceAbandoned: focused });
  const [zoneIndex, setZoneIndex] = useState(0);
  const [showZoneErrors, setShowZoneErrors] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [activeItemKey, setActiveItemKey] = useState<string | null>(null);

  const zones = useMemo(
    () => (template ? buildPtiZones(template) : []),
    [template]
  );
  const zone = zones[Math.min(zoneIndex, Math.max(zones.length - 1, 0))] ?? null;
  const option = matchEquipmentOption(equipmentOptions, draft?.truckId ?? null);
  const emptyReason = todayQuery.data?.data.equipmentEmptyReason ?? null;

  // A resumed draft already queued for submission has nothing left to answer.
  // See the note this replaces in `pti-checklist-screen.tsx` (C-72): it runs
  // before every early return, and `loadDraftByKey` returns null for a retired
  // draft, so it can never fire for a settled one.
  useEffect(() => {
    if (draft?.completedAt !== null && draft?.completedAt !== undefined) {
      router.replace(ptiSuccessRoute(type));
    }
  }, [draft?.completedAt, router, type]);

  // 396.13(b) is a GATE, not a checklist row, and routing to it from the Today
  // card alone would be display-only (C-2): a resumed draft, a deep link or a
  // Back tap all reach the walk directly. The condition is the server's
  // `reviewRequired`, and it clears only once the driver's certification is
  // durably in the draft.
  const needsPriorReview =
    option?.reviewRequired === true &&
    draft !== null &&
    draft.completedAt === null &&
    draft.priorReview === null;
  useEffect(() => {
    if (needsPriorReview) router.replace(ptiPriorReportRoute(type));
  }, [needsPriorReview, router, type]);

  // Zone telemetry (spec §2, principle 7). Fire-and-forget: it is a
  // measurement, and a measurement may never fail a walk.
  const draftKeyValue = draft?.key ?? null;
  const zoneKey = zone?.key ?? null;
  useEffect(() => {
    if (!draft || !zoneKey) return;
    void recordDraftZoneTiming(draft, zoneKey, 'entered').catch(() => undefined);
    // Only the identity of the draft and the zone may retrigger this — `draft`
    // itself is a fresh object after every store write, including this one's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKeyValue, zoneKey]);

  if (todayError && (!template || !draft)) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail={todayError.message || "Reconnect to load today's checklist."}
          title="Inspection unavailable"
          tone="danger"
        />
        <ActionRow title="Review saved inspections" detail="Resume a saved report or resolve work needing attention" onPress={() => router.push('/pti/history')} />
      </FieldScreen>
    );
  }

  if (alreadyCompletedOnServer && draft?.completedAt == null) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail="This inspection was already submitted for today's shift."
          title="Already completed"
          tone="info"
        />
      </FieldScreen>
    );
  }

  if (!todayLoading && !draft && equipmentOptions.length === 0) {
    return (
      <PtiEquipmentGate
        accessibilityLayout={accessibilityLayout}
        badgeLabel="Action needed"
        detail={equipmentEmptyDetail(emptyReason)}
        title="No active rig assigned"
      />
    );
  }

  if (!todayLoading && !draft && equipmentOptions.length > 1) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <PtiEquipmentGate
          accessibilityLayout={accessibilityLayout}
          badgeLabel={`${equipmentOptions.length} rigs`}
          detail={selectionError}
          embedded
          title="Select rig"
        />
        <View style={styles.equipmentList}>
          {equipmentOptions.map((candidate) => (
            <FieldPressable
              accessibilityHint="Starts the inspection for this assigned equipment"
              accessibilityRole="button"
              key={candidate.id}
              onPress={() => {
                setSelectionError(null);
                void startWithEquipment(candidate.id).catch((cause) =>
                  setSelectionError(
                    cause instanceof Error
                      ? cause.message
                      : 'Could not select that equipment.'
                  )
                );
              }}
              restColor={palette.surfaceMuted}
              style={styles.equipmentOption}>
              <Text
                maxFontSizeMultiplier={1.8}
                style={[styles.equipmentTitle, { color: palette.ink }]}>
                {candidate.truckUnitNumber}
                {candidate.trailerUnitNumber
                  ? ` + ${candidate.trailerUnitNumber}`
                  : ''}
              </Text>
              <Text
                maxFontSizeMultiplier={1.8}
                style={[styles.equipmentDetail, { color: palette.muted }]}>
                {candidate.tripId ? 'Assigned trip' : 'Assigned load'}
              </Text>
            </FieldPressable>
          ))}
        </View>
      </FieldScreen>
    );
  }

  // A draft from a previous shift day that holds work: the driver decides
  // before any zone renders — and BEFORE the template guard below, because a
  // draft whose template the server no longer serves (a reassignment, two
  // content generations) would otherwise sit on "Loading checklist…" with
  // the only way out behind that return (review R1). The choice needs no
  // template. The 396.13 gate shows the same choice, so a draft that still
  // owes its prior-report review resolves it there.
  if (shiftDayConflict && !needsPriorReview) {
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

  if (todayLoading || !ready || !template || !draft || !zone) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <Text maxFontSizeMultiplier={1.8} style={{ color: palette.muted }}>
          Loading checklist…
        </Text>
      </FieldScreen>
    );
  }

  if (draft.completedAt !== null || needsPriorReview) return null;

  const zoneState = ptiZoneState(zone, draft.answers);
  const isLastZone = zoneIndex >= zones.length - 1;
  const activeItem =
    zone.items.find((item) => item.key === activeItemKey) ?? null;
  const cleanLastReport =
    option?.lastInspection && option.lastInspection.defects.length === 0
      ? `Last report: clean · ${formatDate(option.lastInspection.completedAt, 'recently')} · ${option.lastInspection.driverName}`
      : null;

  const closeSheet = () => setActiveItemKey(null);

  const saveAnswer = (itemKey: string, answer: PtiAnswer | null) => {
    void saveDraftAnswer(draft, zone.key, itemKey, answer);
    closeSheet();
  };

  const advance = () => {
    // "All clear" only expands a zone the driver has NOT flagged. Once there is
    // a defect the button stops making a claim about the zone and simply moves
    // on, so untouched rows in a defect zone still fill Pass — the affirmative
    // record is per zone, not per verdict.
    const next = clearZoneAnswers(zone, draft.answers);
    const missingPhotos = missingPtiPhotoKeys(template.sections, next, draft.photos, requireDefectPhoto);
    const blocked = [...blockingAnswerKeys(template, next), ...missingPhotos];
    if (zone.items.some((item) => blocked.includes(answerKey(zone.key, item.key)))) {
      setShowZoneErrors(true);
      return;
    }
    void saveDraftAnswers(draft, next);
    void recordDraftZoneTiming(draft, zone.key, 'cleared').catch(() => undefined);
    setShowZoneErrors(false);
    if (!isLastZone) {
      setZoneIndex(zoneIndex + 1);
      return;
    }
    if (!canSubmitChecklist(template, next) || missingPhotos.length > 0) {
      const stillBlocked = new Set(blocked);
      const firstBlocked = zones.findIndex((candidate) =>
        candidate.items.some((item) =>
          stillBlocked.has(answerKey(candidate.key, item.key))
        )
      );
      if (firstBlocked >= 0) setZoneIndex(firstBlocked);
      setShowZoneErrors(true);
      return;
    }
    router.push(ptiReviewRoute(type));
  };

  return (
    <View style={styles.screen}>
      <FieldScreen contentContainerStyle={styles.content}>
        <View style={styles.identity}>
          <Text
            maxFontSizeMultiplier={1.6}
            style={[styles.identityValue, { color: palette.ink }]}>
            {draft.equipmentLabel}
          </Text>
          <Text
            accessibilityLabel={zoneStepperAccessibilityLabel(zone, zones.length)}
            maxFontSizeMultiplier={1.7}
            style={[styles.zoneTitle, { color: palette.ink }]}>
            {zoneStepperLabel(zone, zones.length)}
          </Text>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.dots}>
            {zones.map((candidate, index) => (
              <View
                key={candidate.key}
                style={[
                  styles.dot,
                  index === zoneIndex && styles.dotActive,
                  {
                    backgroundColor:
                      index <= zoneIndex ? palette.ink : palette.line,
                  },
                ]}
              />
            ))}
          </View>
          {cleanLastReport ? (
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.lastReport, { color: palette.muted }]}>
              {cleanLastReport}
            </Text>
          ) : null}
        </View>

        <PtiZoneArtwork key={zone.key} zone={zone} zones={zones} />

        {showZoneErrors ? (
          <FieldAlert
            detail={requireDefectPhoto ? 'Each defect needs a note and a photo before you can move on.' : 'A critical failure needs a note before you can move on.'}
            title="This section needs attention"
            tone="danger"
          />
        ) : null}

        <View style={styles.items}>
          {zone.items.map((item, index) => (
            <PtiItemRow
              accessibilityLayout={accessibilityLayout}
              answer={draft.answers[answerKey(zone.key, item.key)]}
              isLast={index === zone.items.length - 1}
              item={item}
              key={item.key}
              onPress={() => setActiveItemKey(item.key)}
              photoCount={
                draft.photos.filter(
                  (photo) =>
                    photo.sectionKey === zone.key && photo.itemKey === item.key
                ).length
              }
            />
          ))}
        </View>

        {/* The ONE secondary on this screen, and only on a zone whose every
            item shares one condition: a bobtail driver must not have to answer
            five securement rows about cargo that is not there. */}
        {zone.conditional && !zoneState.notApplicable ? (
          <FieldAction
            haptic="selection"
            label={zoneSkipLabel(zone.conditional)}
            onPress={() => {
              void saveDraftAnswers(
                draft,
                notApplicableZoneAnswers(zone, draft.answers)
              );
            }}
            tone="secondary"
          />
        ) : null}
      </FieldScreen>

      {/* Thumb zone (spec principle 8 / HIG): the one primary lives in the
          bottom safe area, with a compact text Back at the left gutter — never
          two stacked full-width slabs (COMPOSITION_SPEC §5). */}
      <View
        style={[
          styles.footer,
          accessibilityLayout && styles.footerAccessibility,
          { backgroundColor: palette.canvas, borderTopColor: palette.line },
        ]}>
        {zoneIndex > 0 ? (
          <FieldPressable
            accessibilityLabel={`Back to ${zones[zoneIndex - 1].label}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => {
              setZoneIndex(zoneIndex - 1);
              setShowZoneErrors(false);
            }}
            style={styles.backAction}>
            <SymbolView name="chevron.left" size={16} tintColor={palette.ink} />
            <Text
              maxFontSizeMultiplier={1.6}
              style={[styles.backLabel, { color: palette.ink }]}>
              Back
            </Text>
          </FieldPressable>
        ) : null}
        <View style={[styles.footerPrimary, accessibilityLayout && styles.footerPrimaryStacked]}>
          <FieldAction
            haptic="confirmation"
            label={walkPrimaryLabel({
              isLastZone,
              defectCount: zoneState.defectCount,
              notApplicable: zoneState.notApplicable,
            })}
            onPress={advance}
          />
        </View>
      </View>

      <PtiDefectSheet
        answer={
          activeItem
            ? draft.answers[answerKey(zone.key, activeItem.key)]
            : undefined
        }
        fontScale={fontScale}
        requireDefectPhoto={requireDefectPhoto}
        item={activeItem}
        onAddPhoto={async (uri) => {
          if (!activeItem) return;
          await enqueuePtiPhoto(draft, zone.key, activeItem.key, uri);
        }}
        onClose={closeSheet}
        onRemovePhoto={async (id) => { await removePtiPhoto(draft, id); }}
        onReplacePhoto={async (photo, uri) => { await replacePtiPhoto(draft, photo.id, photo.localUri, uri); }}
        photos={draft.photos.filter((photo) => photo.sectionKey === zone.key && photo.itemKey === activeItem?.key)}
        onRemove={() => activeItem && saveAnswer(activeItem.key, null)}
        onSave={(answer) => activeItem && saveAnswer(activeItem.key, answer)}
        photoCount={
          activeItem
            ? draft.photos.filter(
                (photo) =>
                  photo.sectionKey === zone.key &&
                  photo.itemKey === activeItem.key
              ).length
            : 0
        }
        visible={activeItem !== null}
      />
    </View>
  );
}

/** The rig this draft is being filled against, so the walk can read its
 *  `lastInspection` / `reviewRequired`. Matched by truck: a driver holds one
 *  truck per shift, and the option id is a trip id that a resumed draft may
 *  no longer carry. */
function matchEquipmentOption(
  options: readonly PtiEquipmentOption[],
  truckId: string | null
): PtiEquipmentOption | null {
  if (options.length === 0) return null;
  if (!truckId) return options.length === 1 ? options[0] : null;
  return options.find((option) => option.truckId === truckId) ?? null;
}

/**
 * C-26 (dead-end guard): "no rig" is not one situation. A grounded truck is
 * not in `equipmentOptions` at all, and telling that driver to call dispatch
 * sends them to someone who cannot help — only the shop's certification
 * releases the unit (396.11(a)(3)).
 */
function equipmentEmptyDetail(reason: string | null): string {
  if (reason === 'unit_out_of_service') {
    return 'Your truck is out of service until the shop certifies the repair on the last report. Dispatch cannot release it — the carrier must certify it first.';
  }
  if (reason === 'no_active_job') {
    return 'You have no active trip or load today. Dispatch must assign one before this inspection can start.';
  }
  return 'Ask dispatch to assign an active truck before starting this inspection. Out-of-service equipment cannot be inspected for a new shift.';
}

/** ONE identity header for every equipment-gate state (COMPOSITION_SPEC §1) —
 *  the states are mutually exclusive early returns, so they share the header
 *  rather than each drawing their own. */
function PtiEquipmentGate({
  accessibilityLayout,
  badgeLabel,
  detail,
  embedded = false,
  title,
}: {
  accessibilityLayout: boolean;
  badgeLabel: string;
  detail: string | null;
  embedded?: boolean;
  title: string;
}) {
  const body = (
    <>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        badgeLabel={badgeLabel}
        eyebrow="PTI equipment"
        title={title}
      />
      {detail ? (
        <FieldAlert detail={detail} title="Assignment required" tone="danger" />
      ) : null}
    </>
  );
  if (embedded) return body;
  return <FieldScreen contentContainerStyle={styles.content}>{body}</FieldScreen>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  equipmentList: { gap: 10 },
  equipmentOption: {
    minHeight: 72,
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    padding: 16,
    gap: 4,
  },
  equipmentTitle: { ...mobileTypography.cardTitle },
  equipmentDetail: { ...mobileTypography.label },
  identity: { gap: 5 },
  identityValue: { ...mobileTypography.title },
  zoneTitle: { ...mobileTypography.sectionTitle },
  dots: { flexDirection: 'row', gap: 6, paddingTop: 3 },
  dot: { width: 7, height: 7, borderRadius: mobileRadius.pill },
  dotActive: { width: 20 },
  lastReport: { ...mobileTypography.meta },
  items: { gap: 0 },
  // The bottom bar's own safe-area clearance is a FIXED padding, the same
  // `inspection-status.tsx` uses — `useSafeAreaInsets` in a screen is what
  // `screen-top-inset.guard.test.ts` forbids, and the guard is right: two
  // copies of an inset rule is how one of them drifts.
  footer: {
    flexShrink: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileSpacing[3],
    paddingBottom: mobileSpacing[6],
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
  },
  footerAccessibility: { flexDirection: 'column-reverse', alignItems: 'stretch' },
  backAction: {
    minHeight: mobileLayout.minimumTouchTarget,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 8,
  },
  backLabel: { ...mobileTypography.bodyStrong },
  footerPrimary: { flex: 1 },
  footerPrimaryStacked: { flex: 0 },
});
