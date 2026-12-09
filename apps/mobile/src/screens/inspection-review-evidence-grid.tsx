import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { SymbolView } from '@/components/symbol-view';
import { PHOTO_ANGLE_LABELS, type PhotoAngle } from '@billingclerk/shared/inspection-shared';
import { evidenceTilePresentationFor } from '@/inspection/inspection-review-contract';
import type { DurableInspectionSession } from '@/inspection/repository';
import {
  inspectionStyles as styles,
  type InspectionPalette,
} from './inspection-screen.styles';

/**
 * The review step's photo grid, split out of `inspection-step-content.tsx`
 * to keep it under the repo's LOC ceiling (`scripts/check-loc.mjs`).
 *
 * Quiet by default (S4, Phase 2 composition rebuild): "saved on this iPhone"
 * used to print amber SAVED LOCALLY caps on every tile, always — the honest
 * default status shouting like an exception. `evidenceTilePresentation`
 * decides which states still earn a colored mark; this component only
 * renders what it returns.
 */
export function EvidenceReviewGrid({
  accessibilityLayout,
  evidence,
  palette,
}: {
  accessibilityLayout: boolean;
  evidence: DurableInspectionSession['evidence'];
  palette: InspectionPalette;
}) {
  if (evidence.length === 0) return null;

  return (
    <View style={styles.photoGrid}>
      {evidence.map((item) => {
        const label = item.angle
          ? PHOTO_ANGLE_LABELS[item.angle as PhotoAngle]
          : 'Extra detail';
        // `evidence`, not just `item.status`: a superseded original (M-26)
        // reads "Replaced" regardless of its own upload status.
        const presentation = evidenceTilePresentationFor(item, evidence);
        const attention = presentation.emphasis === 'attention';
        const tone = item.status === 'syncing' ? palette.info : palette.danger;
        return (
          <View
            accessibilityLabel={`${label}, ${presentation.label}`}
            key={item.id}
            style={[
              styles.photoTile,
              accessibilityLayout && styles.photoTileAccessibility,
              { backgroundColor: palette.surface },
            ]}>
            <View style={[styles.photoThumb, { backgroundColor: palette.surfaceMuted }]}>
              {item.localUri ? (
                <Image
                  contentFit="cover"
                  recyclingKey={item.id}
                  source={item.localUri}
                  style={StyleSheet.absoluteFill}
                  transition={120}
                />
              ) : (
                <SymbolView name="photo" tintColor={palette.faint} size={20} />
              )}
            </View>
            <View style={styles.photoMeta}>
              <Text
                maxFontSizeMultiplier={1.8}
                numberOfLines={accessibilityLayout ? 2 : 1}
                style={[styles.photoLabel, { color: palette.ink }]}>
                {label}
              </Text>
              <View style={styles.photoStatusRow}>
                {attention ? (
                  <SymbolView
                    name={
                      item.status === 'syncing'
                        ? 'arrow.triangle.2.circlepath'
                        : 'exclamationmark.triangle.fill'
                    }
                    size={11}
                    tintColor={tone}
                  />
                ) : null}
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.photoStatusText, { color: attention ? tone : palette.faint }]}>
                  {presentation.label}
                </Text>
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );
}
