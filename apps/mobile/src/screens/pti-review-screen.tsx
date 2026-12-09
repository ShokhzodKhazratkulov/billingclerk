import { missingPtiPhotoKeys } from '@/pti/pti-photo-policy';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import {
  FieldAction,
  FieldAlert,
  FieldPressable,
  FieldScreen,
  FieldTextInput,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import {
  defectSummary,
  isSafeToOperate,
  parseOdometerInput,
  type PtiTemplate,
  type PtiType,
} from '@/pti/pti-domain';
import {
  attestationEquipmentLabel,
  attestationParagraph,
  verdictHeadline,
  verdictSafetyLine,
} from '@/pti/pti-zone-contract';
import {
  queuePtiSubmission,
  saveDraftFields,
  type PtiDraft,
} from '@/pti/pti-repository';
import { syncPtiDraft } from '@/pti/pti-sync';
import { formatDateUTC } from '@/domain/format';
import { useScreenFocused } from '@/lib/use-screen-focused';
import { usePtiDraft } from '@/pti/use-pti-draft';
import { ptiChecklistRoute, ptiSignRoute, ptiSuccessRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { PtiShiftDayConflict } from './pti-shift-day-conflict';
import { PtiStatusArtwork } from '@/design/pti/pti-artwork';
import { ptiVerdictMark } from '@/design/pti/pti-artwork-contract';

export function PtiReviewScreen({ type }: { type: PtiType }) {
  const router = useRouter();
  // Live focus for the shift-day judgement only (no auto-start here): a
  // driver who camps on this screen across midnight plus four hours is
  // offered the same choice the entry screens make, instead of signing under
  // yesterday inside the server's window (review R2). A draft on this screen
  // always holds work, so the verdict can only be `stale` — never a discard.
  const focused = useScreenFocused();
  const { continueAsToday, draft, ready, requireDefectPhoto, shiftDayConflict, startOver, template } =
    usePtiDraft(type, { replaceAbandoned: focused });

  useEffect(() => {
    // A submission already in flight (e.g. resumed after a relaunch) has
    // nothing left to review — go straight to the syncing/success state.
    if (draft?.completedAt) router.replace(ptiSuccessRoute(type));
  }, [draft?.completedAt, router, type]);

  // Both answers return to the walk: "continue" cleared the signature and the
  // prior-report certification that named the old day, so the walk re-runs
  // its gate; "start over" deleted the draft this screen was showing.
  if (shiftDayConflict && draft && !draft.completedAt) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <PtiShiftDayConflict
          conflict={shiftDayConflict}
          onContinue={async () => {
            await continueAsToday();
            router.replace(ptiChecklistRoute(type));
          }}
          onStartOver={async () => {
            await startOver();
            router.replace(ptiChecklistRoute(type));
          }}
        />
      </FieldScreen>
    );
  }

  if (!ready || !draft || !template || draft.completedAt) return null;

  // Keyed on the draft so the form's local text state initializes fresh
  // exactly once per draft — no effect needed to sync it in.
  return <PtiReviewForm requireDefectPhoto={requireDefectPhoto} draft={draft} key={draft.key} template={template} type={type} />;
}

function PtiReviewForm({
  draft,
  template,
  type,
  requireDefectPhoto,
}: {
  draft: PtiDraft;
  template: PtiTemplate;
  requireDefectPhoto: boolean;
  type: PtiType;
}) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { isDemo } = useApp();
  const [odometerText, setOdometerText] = useState(
    draft.odometer !== null ? String(draft.odometer) : ''
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const defects = defectSummary(template, draft.answers);
  const safe = isSafeToOperate(template, draft.answers);
  const missingPhotos = missingPtiPhotoKeys(template.sections, draft.answers, draft.photos, requireDefectPhoto).length;

  const submit = async () => {
    setError(null);
    let odometer: number | null;
    try {
      odometer = parseOdometerInput(odometerText);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Odometer is invalid.');
      return;
    }
    // C-2: this is a convenience, not the gate. `pti-transport.ts` refuses a
    // submission with no `signatureUri`, and the server refuses it again.
    if (!draft.signatureUri) {
      setError('A signature is required before submitting.');
      return;
    }
    if (missingPhotos > 0) {
      setError('Add a photo for each defect. Return to the checklist to attach the missing evidence.');
      return;
    }
    setSubmitting(true);
    try {
      const current = await saveDraftFields(draft, {
        odometer,
      });

      await queuePtiSubmission(current, null);

      // Best-effort immediate sync — the offline provider drains this on its
      // own schedule too, so a failure or offline device here is not fatal.
      void syncPtiDraft(
        type,
        (templateId) => (templateId === template.id ? template : null),
        { demo: isDemo }
      );
      router.replace(ptiSuccessRoute(type));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the signature.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      {draft.signatureUri && draft.locationEvidence?.status !== 'captured' ? (
        <FieldAlert title="Location needs review" detail="Your inspection and signature will be saved. Dispatch must authorize a location exception for required work. You can sign again to retry GPS." />
      ) : null}
      {/* No ScreenIdentityHeader (§1, M-46): this is a pushed screen and the
          native header already says "Review & sign" — the old eyebrow
          repeated it verbatim. The body opens with the object (the
          equipment) instead. */}
      <View style={styles.equipmentIdentity}>
        <Text style={[styles.equipmentValue, { color: palette.ink }]}>
          {draft.equipmentLabel ?? 'Assigned equipment'}
        </Text>
        <Text style={[styles.equipmentMeta, { color: palette.muted }]}>{template.name}</Text>
      </View>

      {error ? <FieldAlert detail={error} title="Can't submit yet" tone="danger" /> : null}

      {/* Flat, on the canvas — no colored slab for "no defects" (M-46): a
          decorative green card duplicated the badge that used to sit above
          it. Green is now spent in exactly one place on this screen, the
          verdict line below.

          The safety line is DERIVED from the severities the driver already
          chose (`isSafeToOperate`), and there is no Safe/Unsafe control to
          disagree with it — the server re-derives the same thing from the
          submitted items and would overrule one anyway (C-2). */}
      <View style={styles.summary}>
        <Text style={[styles.summaryTitle, { color: palette.ink }]}>
          {verdictHeadline(defects)}
        </Text>
        <PtiStatusArtwork mark={ptiVerdictMark(defects)} size={64} />
        {defects.hasDefects ? (
          <Text style={[styles.summaryDetail, { color: palette.muted }]}>
            {defects.minor} minor · {defects.needsRepair} needs repair · {defects.outOfService} out of service
          </Text>
        ) : null}
        <Text style={[styles.summaryDetail, { color: safe ? palette.successInk : palette.dangerInk }]}>
          {verdictSafetyLine(safe)}
        </Text>
      </View>

      {missingPhotos > 0 ? (
        <View style={styles.fields}>
          <FieldAlert title="Add defect photos" detail={`${missingPhotos} defect${missingPhotos === 1 ? '' : 's'} still need a photo before signing.`} tone="danger" />
          <FieldAction label="Return to checklist" onPress={() => router.push(ptiChecklistRoute(type))} tone="secondary" />
        </View>
      ) : null}

      <View style={styles.fields}>
        <FieldTextInput
          keyboardType="number-pad"
          label="Odometer (optional)"
          onChangeText={setOdometerText}
          placeholder="Miles"
          value={odometerText}
        />
      </View>

      {/* Read-then-agree (spec §2 screen 3; Samsara's "read the certification
          statement and tap Agree – Submit"). The 396.13 sentence appears ONLY
          when the driver actually passed the prior-report gate — certifying a
          review that never happened would be a false statement, so the
          paragraph is derived from `draft.priorReview`, not from a constant. */}
      <Text style={[styles.attestation, { color: palette.ink }]}>
        {attestationParagraph({
          equipmentLabel: attestationEquipmentLabel(
            draft.equipmentLabel ?? 'this equipment'
          ),
          dateLabel: attestationDateLabel(draft.shiftDate),
          defectCount: defects.total,
          safe,
          priorReviewed: draft.priorReview !== null,
        })}
      </Text>

      {/* C-75: signing is its own full-screen landscape route now
          (`pti/[type]/sign`). What lives here is the RECORD — the staged PNG
          read straight from the durable draft, so it survives a relaunch and
          nothing on this screen holds the strokes in memory. */}
      <View style={styles.signature}>
        <View style={styles.signatureRow}>
          <Text style={[styles.signatureLabel, { color: palette.ink }]}>Driver signature</Text>
          <FieldPressable
            accessibilityHint="Opens the full-screen signing pad"
            accessibilityState={{ disabled: missingPhotos > 0 }}
            disabled={missingPhotos > 0}
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => router.push(ptiSignRoute(type))}
            style={styles.signatureAction}>
            <Text style={[styles.signatureActionText, { color: palette.ink }]}>
              {draft.signatureUri ? 'Re-sign' : 'Sign'}
            </Text>
          </FieldPressable>
        </View>
        {draft.signatureUri ? (
          <Image
            accessibilityLabel="Driver signature image"
            contentFit="contain"
            source={draft.signatureUri}
            style={[styles.signatureImage, { borderColor: palette.line }]}
            transition={120}
          />
        ) : (
          <Text style={[styles.signatureEmpty, { color: palette.muted }]}>
            Not signed yet.
          </Text>
        )}
      </View>

      <FieldAction
        disabled={submitting || !draft.signatureUri || missingPhotos > 0}
        haptic="confirmation"
        label={
          submitting
            ? 'Saving inspection…'
            : safe
              ? 'Submit inspection'
              : 'Submit & place rig out of service'
        }
        onPress={() => void submit()}
      />
    </FieldScreen>
  );
}

/** The inspection day, spelled with its year — this sentence is a legal
 *  certification and "Sep 9" alone does not date one. `shiftDate` is a
 *  `YYYY-MM-DD` date-day string, so the year is read from it directly rather
 *  than from a local clock that may already have rolled over. */
function attestationDateLabel(shiftDate: string | null): string {
  if (!shiftDate) return 'today';
  const day = formatDateUTC(shiftDate, 'today');
  return day === 'today' ? day : `${day}, ${shiftDate.slice(0, 4)}`;
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  equipmentIdentity: { gap: 3 },
  equipmentValue: { ...mobileTypography.title },
  equipmentMeta: { ...mobileTypography.meta },
  // Flat now (M-46) — no card fill, no radius, no padding of its own; the
  // gap between lines is the only geometry left.
  summary: { gap: 4 },
  summaryTitle: { ...mobileTypography.cardTitle },
  summaryDetail: { ...mobileTypography.label },
  attestation: { ...mobileTypography.body },
  fields: { gap: 14 },
  signature: { gap: 9 },
  signatureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  signatureLabel: { ...mobileTypography.bodyStrong },
  signatureAction: {
    minHeight: mobileLayout.minimumTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: 9,
  },
  signatureActionText: { ...mobileTypography.label },
  signatureImage: {
    height: 120,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
  },
  signatureEmpty: { ...mobileTypography.label },
});
