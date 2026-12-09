import { reencodePhotoForUpload } from '@/inspection/photo-downscale';
import type { PtiQueuedPhoto } from '@/pti/pti-store';
import { PtiPhotoStrip } from './pti-photo-strip';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { PtiStatusArtwork } from '@/design/pti/pti-artwork';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  CameraEvidenceCapture,
  FieldAction,
  FieldFormSheet,
  FieldPressable,
  FieldTextInput,
  containerFor,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import {
  defaultPtiSeverity,
  type PtiAnswer,
  type PtiSeverity,
  type PtiTemplateItem,
} from '@/pti/pti-domain';
import { severityWord } from '@/pti/pti-zone-contract';

/** Samsara's cap, and the one this app enforces: four photos per item. */
export const PTI_DEFECT_PHOTO_LIMIT = 4;

const SEVERITIES: PtiSeverity[] = ['Minor', 'NeedsRepair', 'OutOfService'];

/**
 * The defect sheet — the ONLY place a driver reports something wrong.
 *
 * Order is Motive's and Samsara's, and it is deliberate: severity first (the
 * safety declaration the server re-derives out-of-service from), then the note,
 * then evidence. The note is REQUIRED for every defect on this client — Whip
 * Around made comments mandatory in June 2025 and a severity word with no
 * sentence behind it is unusable by the shop. The server's own rule stays
 * critical-only for one release (C-65: old clients still hold queued
 * submissions with note-less non-critical Fails), so this gate is a client
 * courtesy, not the enforcement — `pti-validation.ts` is.
 */
export function PtiDefectSheet({
  answer,
  fontScale,
  item,
  onAddPhoto,
  onRemovePhoto,
  onReplacePhoto,
  photos,
  onClose,
  onRemove,
  onSave,
  photoCount,
  requireDefectPhoto = true,
  visible,
}: {
  answer: PtiAnswer | undefined;
  fontScale: number;
  item: PtiTemplateItem | null;
  onAddPhoto: (uri: string) => Promise<void>;
  onRemovePhoto: (id: string) => Promise<void>;
  onReplacePhoto: (photo: PtiQueuedPhoto, uri: string) => Promise<void>;
  photos: readonly PtiQueuedPhoto[];
  onClose: () => void;
  onRemove: () => void;
  onSave: (answer: PtiAnswer) => void;
  photoCount: number;
  requireDefectPhoto?: boolean;
  visible: boolean;
}) {
  if (!item) return null;
  return (
    <FieldFormSheet
      onClose={onClose}
      subtitle={item.help}
      title={item.label}
      visible={visible}>
      {/* KEYED ON THE ITEM, not synced by an effect: the sheet's severity and
          note are seeded once per row, and a `key` change is the only thing
          that reseeds them. An effect writing state on open would fight the
          driver's own typing (every keystroke lands in the draft and comes
          back as a new `answer`), and it is the cascading-render shape the
          lint rule forbids. */}
      {visible ? (
        <PtiDefectForm
          answer={answer}
          fontScale={fontScale}
          item={item}
          key={item.key}
          onAddPhoto={onAddPhoto}
          onRemovePhoto={onRemovePhoto}
          onReplacePhoto={onReplacePhoto}
          photos={photos}
          onRemove={onRemove}
          onSave={onSave}
          photoCount={photoCount}
          requireDefectPhoto={requireDefectPhoto}
        />
      ) : null}
    </FieldFormSheet>
  );
}

function PtiDefectForm({
  answer,
  fontScale,
  item,
  onAddPhoto,
  onRemovePhoto,
  onReplacePhoto,
  photos,
  onRemove,
  onSave,
  photoCount,
  requireDefectPhoto = true,
}: {
  answer: PtiAnswer | undefined;
  fontScale: number;
  item: PtiTemplateItem;
  onAddPhoto: (uri: string) => Promise<void>;
  onRemovePhoto: (id: string) => Promise<void>;
  onReplacePhoto: (photo: PtiQueuedPhoto, uri: string) => Promise<void>;
  photos: readonly PtiQueuedPhoto[];
  onRemove: () => void;
  onSave: (answer: PtiAnswer) => void;
  photoCount: number;
  requireDefectPhoto?: boolean;
}) {
  const palette = useMobilePalette();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const editing = answer?.result === 'Fail';
  const [severity, setSeverity] = useState<PtiSeverity>(
    answer?.result === 'Fail'
      ? (answer.severity ?? defaultPtiSeverity(item))
      : defaultPtiSeverity(item),
  );
  const [note, setNote] = useState(
    answer?.result === 'Fail' ? (answer.note ?? '') : '',
  );

  const locked = item.critical;
  const effectiveSeverity: PtiSeverity = locked ? 'OutOfService' : severity;
  const noted = note.trim().length > 0;
  const dangerSignal = containerFor(palette, 'danger');
  const atPhotoLimit = photoCount >= PTI_DEFECT_PHOTO_LIMIT;

  return (
    <ScrollView
      contentContainerStyle={styles.body}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      {locked ? (
        <View
          style={[styles.lock, { backgroundColor: dangerSignal.fill }]}
          testID="pti-critical-oos-lock">
          <PtiStatusArtwork mark="critical" size={40} />
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.lockText, { color: dangerSignal.ink }]}>
            Critical failure · this rig will be placed out of service
          </Text>
        </View>
      ) : (
        <View style={styles.field}>
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.fieldLabel, { color: palette.ink }]}>
            How bad is it?
          </Text>
          {/* ONE segmented control (`control` radius, hairline dividers),
                and its selection is ACHROMATIC — foundation.ts's law. Every
                option here means something is wrong, so colouring the choice
                would spend the danger signal three ways and say nothing. The
                one place it IS spent is the out-of-service consequence line
                below, which is a real, specific outcome. */}
          <View
            style={[
              styles.segmentGroup,
              { borderColor: palette.line },
              accessibilityLayout && styles.segmentGroupAccessibility,
            ]}>
            {SEVERITIES.map((option, index) => {
              const selected = severity === option;
              return (
                <FieldPressable
                  accessibilityLabel={`Severity ${severityWord(option)}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  key={option}
                  onPress={() => {
                    void triggerFieldHaptic('selection');
                    setSeverity(option);
                  }}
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
                  testID={`pti-severity-${option}`}>
                  <Text
                    maxFontSizeMultiplier={1.6}
                    style={[
                      styles.segmentText,
                      {
                        color: selected ? palette.onSelectedChip : palette.muted,
                      },
                    ]}>
                    {severityWord(option)}
                  </Text>
                </FieldPressable>
              );
            })}
          </View>
          {severity === 'OutOfService' ? (
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.consequence, { color: palette.dangerInk }]}>
              This rig will be placed out of service.
            </Text>
          ) : null}
        </View>
      )}

      <FieldTextInput
        accessibilityLabel={`${item.label} note`}
        label="What did you find?"
        multiline
        onChangeText={setNote}
        placeholder="Describe it for the shop"
        testID={`pti-note-${item.key}`}
        value={note}
      />

      <View style={styles.field}>
        <View style={styles.photoHeading}>
          <PtiStatusArtwork mark="photo" size={48} />
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.fieldLabel, { color: palette.ink }]}>
            {requireDefectPhoto ? 'Photo (required)' : 'Photo (optional)'}
          </Text>
        </View>
        {atPhotoLimit ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.hint, { color: palette.muted }]}>
            {PTI_DEFECT_PHOTO_LIMIT} photos attached — the limit for one check.
          </Text>
        ) : (
          <CameraEvidenceCapture
            accessibilityLayout={accessibilityLayout}
            label={`${item.label} photo`}
            onCaptured={onAddPhoto}
            palette={palette}
          />
        )}
        <PtiPhotoStrip photos={photos} onRemove={onRemovePhoto}
          onPrepare={async (photo) => { await onReplacePhoto(photo, await reencodePhotoForUpload(photo.localUri)); }} />
        {photoCount > 0 && !atPhotoLimit ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.hint, { color: palette.muted }]}>
            {photoCount} photo{photoCount === 1 ? '' : 's'} attached
          </Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <FieldAction
          disabled={!noted || (requireDefectPhoto && photoCount === 0)}
          haptic="confirmation"
          label="Save defect"
          onPress={() =>
            onSave({
              result: 'Fail',
              severity: effectiveSeverity,
              note: note.trim(),
            })
          }
        />
        {/* §5: a disabled primary says WHY, in one muted line beneath it. */}
        {!noted ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.hint, { color: palette.muted }]}>
            A note is required — the shop cannot act on a severity alone.
          </Text>
        ) : null}
        {requireDefectPhoto && photoCount === 0 ? (
          <Text maxFontSizeMultiplier={1.8} style={[styles.hint, { color: palette.muted }]}>
            Add a photo of this defect before saving.
          </Text>
        ) : null}
        {editing ? (
          <FieldAction
            haptic="rejection"
            label="Remove defect"
            onPress={onRemove}
            tone="secondary"
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { gap: mobileLayout.sectionGap, paddingBottom: mobileSpacing[5] },
  field: { gap: 8 },
  photoHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fieldLabel: { ...mobileTypography.label },
  hint: { ...mobileTypography.meta },
  consequence: { ...mobileTypography.label },
  lock: {
    minHeight: 48,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  lockText: { flex: 1, ...mobileTypography.label },
  segmentGroup: {
    flexDirection: 'row',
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
  actions: { gap: 10 },
});
