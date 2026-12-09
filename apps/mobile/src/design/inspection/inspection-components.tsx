import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { SymbolView } from '@/components/symbol-view';
import {
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '../foundation';
import { containerFor } from '../containers';
import { FieldAction, StatusIndicator } from '../mobile-components';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  signedAtLabel,
  syncActionOffered,
  syncActionStatus,
  syncBannerPresentation,
  syncButtonLabel,
  type SyncBannerStatus,
} from '@/inspection/inspection-review-contract';

export type EvidenceState = 'queued' | 'uploading' | 'synced' | 'failed';

export type EvidenceGridItem = {
  id: string;
  label: string;
  state: EvidenceState;
  uri?: string | null;
};

export function EvidenceGrid({
  accessibilityLayout,
  items,
}: {
  accessibilityLayout: boolean;
  items: readonly EvidenceGridItem[];
}) {
  const palette = useMobilePalette();
  if (items.length === 0) {
    return (
      <View
        accessibilityLabel="No photos captured"
        style={[
          styles.evidenceEmpty,
          { backgroundColor: palette.surface, borderColor: palette.line },
        ]}>
        <SymbolView name="camera" tintColor={palette.faint} size={24} />
        <Text style={[styles.emptyTitle, { color: palette.ink }]}>No photos captured</Text>
        <Text
          maxFontSizeMultiplier={2}
          style={[styles.emptyBody, { color: palette.muted }]}>
          Required angles remain visible until durable evidence is saved.
        </Text>
      </View>
    );
  }

  return (
    <View accessibilityLabel={`${items.length} evidence items`} style={styles.evidenceGrid}>
      {items.map((item) => (
        <EvidenceTile
          accessibilityLayout={accessibilityLayout}
          item={item}
          key={item.id}
        />
      ))}
    </View>
  );
}

function EvidenceTile({
  accessibilityLayout,
  item,
}: {
  accessibilityLayout: boolean;
  item: EvidenceGridItem;
}) {
  const palette = useMobilePalette();
  const state = evidenceStatePresentation(item.state);
  const tone = {
    danger: palette.danger,
    info: palette.info,
    success: palette.success,
    // D2-1, same ruling as `evidenceTilePresentation`: "saved on this phone,
    // not yet uploaded" is the ordinary outcome of a durable-first design on
    // every tile, always. A quiet mark, never an amber one.
    quiet: palette.muted,
  }[state.tone];
  return (
    <View
      accessibilityLabel={`${item.label}, ${state.label}`}
      style={[
        styles.evidenceTile,
        accessibilityLayout && styles.evidenceTileAccessibility,
        { backgroundColor: palette.surface, borderColor: palette.line },
      ]}>
      <View style={[styles.thumbnail, { backgroundColor: palette.surfaceMuted }]}>
        {item.uri ? (
          <Image
            accessibilityLabel={`${item.label} evidence photo`}
            contentFit="cover"
            recyclingKey={item.id}
            source={item.uri}
            style={StyleSheet.absoluteFill}
            transition={120}
          />
        ) : (
          <SymbolView name="photo" tintColor={palette.faint} size={24} />
        )}
      </View>
      <View style={styles.evidenceCopy}>
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={accessibilityLayout ? 2 : 1}
          style={[styles.evidenceLabel, { color: palette.ink }]}>
          {item.label}
        </Text>
        <View style={styles.evidenceState}>
          <SymbolView name={state.icon} tintColor={tone} size={14} />
          <Text style={[styles.evidenceStateText, { color: tone }]}>{state.label}</Text>
        </View>
      </View>
    </View>
  );
}

function evidenceStatePresentation(state: EvidenceState) {
  return {
    failed: {
      icon: 'exclamationmark.triangle.fill' as const,
      label: 'Failed',
      tone: 'danger' as const,
    },
    queued: {
      icon: 'iphone.and.arrow.forward' as const,
      label: 'Saved locally',
      tone: 'quiet' as const,
    },
    synced: {
      icon: 'checkmark.icloud.fill' as const,
      label: 'Synced',
      tone: 'success' as const,
    },
    uploading: {
      icon: 'arrow.triangle.2.circlepath' as const,
      label: 'Uploading',
      tone: 'info' as const,
    },
  }[state];
}

export type DamageMarker = {
  code: string;
  id: string;
  x: number;
  y: number;
};

export function DamageAnnotation({
  imageUri,
  markers,
  onAddMarker,
  onRemoveMarker,
}: {
  imageUri?: string | null;
  markers: readonly DamageMarker[];
  onAddMarker?: (point: { x: number; y: number }) => void;
  onRemoveMarker?: (markerId: string) => void;
}) {
  const palette = useMobilePalette();
  const [size, setSize] = useState({ height: 0, width: 0 });
  const editable = Boolean(onAddMarker);
  const addMarker = (event: GestureResponderEvent) => {
    if (!onAddMarker || !size.width || !size.height) return;
    onAddMarker({
      x: Math.max(0, Math.min(1, event.nativeEvent.locationX / size.width)),
      y: Math.max(0, Math.min(1, event.nativeEvent.locationY / size.height)),
    });
  };
  const recordSize = (event: LayoutChangeEvent) => setSize(event.nativeEvent.layout);

  return (
    <View style={styles.annotationGroup}>
      <View style={styles.annotationHeading}>
        <Text style={[styles.annotationTitle, { color: palette.ink }]}>
          Damage annotation
        </Text>
        <Text style={[styles.annotationCount, { color: palette.muted }]}>
          {markers.length} {markers.length === 1 ? 'mark' : 'marks'}
        </Text>
      </View>
      <Pressable
        accessibilityHint={editable ? 'Double tap to add a damage mark.' : undefined}
        accessibilityLabel="Vehicle damage annotation"
        accessibilityRole={editable ? 'button' : 'image'}
        onLayout={recordSize}
        onPress={addMarker}
        style={[
          styles.annotation,
          { backgroundColor: palette.instrumentDeep, borderColor: palette.line },
        ]}>
        {imageUri ? (
          <Image contentFit="cover" source={imageUri} style={StyleSheet.absoluteFill} />
        ) : (
          <View style={styles.vehicleSchematic}>
            <SymbolView
              name="car.side.fill"
              tintColor={palette.instrumentDeepMuted}
              size={112}
            />
            <Text style={[styles.schematicLabel, { color: palette.instrumentDeepMuted }]}>
              Vehicle profile
            </Text>
          </View>
        )}
        {markers.map((marker) => (
          <Pressable
            accessibilityLabel={`Damage ${marker.code}. ${onRemoveMarker ? 'Remove mark.' : ''}`}
            accessibilityRole={onRemoveMarker ? 'button' : 'text'}
            key={marker.id}
            onPress={
              onRemoveMarker
                ? (event) => {
                    event.stopPropagation();
                    onRemoveMarker(marker.id);
                  }
                : undefined
            }
            style={[
              styles.markerTarget,
              {
                left: `${Math.max(0, Math.min(1, marker.x)) * 100}%`,
                top: `${Math.max(0, Math.min(1, marker.y)) * 100}%`,
              },
            ]}>
            <View style={[styles.marker, { backgroundColor: palette.danger }]}>
              {/* M-43: a 28pt circular badge has no room to grow with Dynamic
                  Type — the code stays fixed rather than clipping or
                  overflowing the pin. */}
              <Text
                allowFontScaling={false}
                style={[styles.markerText, { color: palette.onMedia }]}>
                {marker.code}
              </Text>
            </View>
          </Pressable>
        ))}
      </Pressable>
      <Text
        maxFontSizeMultiplier={2}
        style={[styles.annotationHint, { color: palette.muted }]}>
        {editable
          ? 'Tap the exact location, then classify the mark.'
          : 'Annotation is locked with the signed evidence.'}
      </Text>
    </View>
  );
}

export function DamageTypePicker<Code extends string>({
  accessibilityLayout,
  onSelect,
  options,
}: {
  accessibilityLayout: boolean;
  onSelect: (code: Code) => void;
  options: readonly { code: Code; label: string }[];
}) {
  const palette = useMobilePalette();
  return (
    <View accessibilityLabel="Damage types" style={styles.damageGrid}>
      {options.map((damage) => (
        <Pressable
          accessibilityLabel={`Add ${damage.label} damage`}
          accessibilityRole="button"
          key={damage.code}
          onPress={() => onSelect(damage.code)}
          style={({ pressed }) => [
            styles.damage,
            accessibilityLayout && styles.damageAccessibility,
            {
              backgroundColor: palette.surface,
              borderColor: palette.danger,
              opacity: pressed ? 0.72 : 1,
            },
          ]}>
          <Text style={[styles.damageCode, { color: palette.danger }]}>
            {damage.code}
          </Text>
          <Text
            maxFontSizeMultiplier={1.9}
            style={[styles.damageLabel, { color: palette.ink }]}>
            {damage.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** One vocabulary, owned by the contract module beside the tone map that
 *  reads it — a second copy here is how a state gains a colour nobody tested. */
export type SyncStatus = SyncBannerStatus;

export function SyncStatusBanner({
  message,
  onSync,
  pending,
  status,
  synced,
}: {
  message?: string | null;
  onSync?: () => void;
  pending: number;
  status: SyncStatus;
  synced: number;
}) {
  const palette = useMobilePalette();
  // D2-1: tone comes from `syncBannerPresentation`, which rules that
  // queued/offline are NEUTRAL (the durable-first default, not an exception)
  // and that danger belongs only to a send that actually failed. The old map
  // painted the ordinary state amber and titled the failed one "Sync needs
  // attention" over "Signed and saved." copy.
  const presentation = syncBannerPresentation(status, {
    pending,
    synced,
    deviceName: platformDeviceName,
  });
  const signal = containerFor(palette, presentation.tone);
  const titleInk = presentation.tone === 'neutral' ? palette.ink : signal.ink;
  const detailInk = presentation.tone === 'neutral' ? palette.muted : signal.ink;
  const detail = message ?? presentation.detail;
  return (
    <View
      accessibilityLabel={`${presentation.title}. ${detail}`}
      style={[styles.sync, { backgroundColor: signal.fill }]}>
      <View style={styles.syncRow}>
        <SymbolView name={presentation.icon} tintColor={signal.glyph} size={21} />
        <View style={styles.syncCopy}>
          {/* Panel round-2 (P6): unclamped, this title wrapped to two jumbo
              lines at accessibility sizes and out-shouted the screen's own
              headline above it. `syncTitle` (now the canonical `label` role,
              13) and `syncDetail` (now `micro`, 11) are both below
              `mobileTypography.body` (15) — the multiplier below is exactly
              the one that keeps the SCALED size at or under that body size at
              any system setting, XXXL included, so this secondary status line
              can never outgrow ordinary body copy. Recalibrated with the §F
              role migration off the old local 12/10 literals — 15/13 ≈ 1.15,
              15/11 ≈ 1.36. */}
          <Text
            maxFontSizeMultiplier={1.15}
            style={[styles.syncTitle, { color: titleInk }]}>
            {presentation.title}
          </Text>
          <Text
            maxFontSizeMultiplier={1.35}
            style={[styles.syncDetail, { color: detailInk }]}>
            {detail}
          </Text>
        </View>
      </View>
      {/* D2-2: the remedy is a real control, not muted grey text on a chip
          beside an alarm. Its WORDS are derived from the status — nothing has
          been retried until something has failed. */}
      {onSync && syncActionOffered(status) ? (
        <FieldAction
          label={syncButtonLabel(syncActionStatus(status))}
          onPress={onSync}
          tone="secondary"
        />
      ) : null}
    </View>
  );
}

/**
 * D2-1. The signature already taken.
 *
 * This used to be a green-filled, green-bordered, green-inked reassurance chip
 * reading "Consignee signature saved offline" — green is rationed to terminal
 * good, and "saved on this phone, not yet sent" is not that. Worse, it drew a
 * `signature` GLYPH where the actual legal artifact — the image the signer
 * drew, which is what a bill of lading carries — was never shown at all.
 *
 * Now: a neutral card that renders the captured signature, with a
 * StatusIndicator dot and the time it was taken.
 */
export function StoredSignature({
  imageUri,
  label,
  signedAt,
}: {
  /** The staged signature PNG on this device (`session.signatures[role]`). */
  imageUri?: string | null;
  label: string;
  signedAt?: string | null;
}) {
  const palette = useMobilePalette();
  return (
    <View
      accessibilityLabel={`${label}. ${signedAtLabel(signedAt)}`}
      style={[
        styles.storedSignature,
        { backgroundColor: palette.surface, borderColor: palette.line },
      ]}>
      <View style={styles.storedHeading}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.storedText, { color: palette.ink }]}>
          {label}
        </Text>
        <StatusIndicator label={signedAtLabel(signedAt)} tone="neutral" />
      </View>
      {imageUri ? (
        <Image
          accessibilityLabel={`${label} image`}
          contentFit="contain"
          source={imageUri}
          style={styles.storedImage}
          transition={120}
        />
      ) : (
        <View style={styles.storedImage}>
          <SymbolView name="signature" tintColor={palette.faint} size={22} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  evidenceEmpty: {
    minHeight: 132,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 18,
    gap: 6,
  },
  // Every fontSize/fontWeight literal below is migrated to the canonical
  // 15-role scale (§F composition rebuild) — this file was the least
  // token-governed in the tree (14 ad-hoc literals, S9). Each migration
  // picks the nearest role by size, accepting the resulting 1-2pt visual
  // delta rather than inventing a 16th role.
  emptyTitle: { ...mobileTypography.bodyStrong },
  emptyBody: { ...mobileTypography.micro, textAlign: 'center' },
  evidenceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  evidenceTile: {
    width: '48%',
    flexGrow: 1,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
  },
  evidenceTileAccessibility: { width: '100%' },
  thumbnail: { height: 104, alignItems: 'center', justifyContent: 'center' },
  evidenceCopy: { padding: 11, gap: 5 },
  evidenceLabel: { ...mobileTypography.label },
  evidenceState: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  evidenceStateText: {
    ...mobileTypography.micro,
    textTransform: 'uppercase',
    letterSpacing: 0.35,
  },
  annotationGroup: { gap: 9 },
  annotationHeading: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  annotationTitle: { ...mobileTypography.body },
  annotationCount: { ...mobileTypography.microNumeric },
  annotation: {
    height: 210,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.card,
    borderCurve: 'continuous',
  },
  vehicleSchematic: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  // `overline` already carries this exact letter-spacing (0.6) and uppercase
  // transform — the nearest possible canonical match.
  schematicLabel: { ...mobileTypography.overline },
  markerTarget: {
    position: 'absolute',
    width: mobileLayout.minimumTouchTarget,
    height: mobileLayout.minimumTouchTarget,
    marginLeft: -22,
    marginTop: -22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  marker: {
    minWidth: 28,
    height: 28,
    borderRadius: mobileRadius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  markerText: { ...mobileTypography.microNumeric },
  annotationHint: { ...mobileTypography.micro },
  damageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  damage: {
    width: '31%',
    flexGrow: 1,
    minHeight: 82,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 12,
    justifyContent: 'space-between',
  },
  damageAccessibility: { width: '48%' },
  damageCode: { ...mobileTypography.title },
  damageLabel: { ...mobileTypography.micro },
  sync: {
    minHeight: 70,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 13,
    gap: 11,
  },
  syncRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  syncCopy: { flex: 1, minWidth: 0, gap: 2 },
  syncTitle: { ...mobileTypography.label },
  syncDetail: { ...mobileTypography.micro },
  storedSignature: {
    minHeight: 76,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 14,
    gap: 10,
  },
  storedHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  storedText: { ...mobileTypography.label, flexShrink: 1 },
  storedImage: {
    height: 96,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
