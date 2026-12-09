import { useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Image } from 'expo-image';
import { FieldPressable } from '../mobile-components';
import { mobileLayout, mobileLightPalette, mobileRadius, mobileTypography, useMobilePalette } from '../foundation';
import type { PtiZone } from '@/pti/pti-zone-contract';
import { ptiWalkMapMatches, type PtiOutcomeMark } from './pti-artwork-contract';
import { ptiItemAsset, ptiZoneAsset, PTI_STATUS_ASSETS, PTI_WALK_MAP } from './pti-assets';

/** Authored ink artwork needs a light ground in both schemes. Do not tint it:
 * blue identifies the inspected part. Adjacent text supplies its accessible name. */
function PtiArtwork({ source, size = 96, wide = false, testID }: {
  source: number;
  size?: number;
  wide?: boolean;
  testID: string;
}) {
  const { width } = useWindowDimensions();
  const heroWidth = Math.min(240, width - 2 * mobileLayout.screenGutter);
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.artwork,
        (wide || size >= 96) && styles.illustration,
        wide
          ? { width: heroWidth, aspectRatio: 2048 / 1365, alignSelf: 'center' }
          : { width: size, height: size },
      ]}>
      <Image
        accessible={false}
        contentFit="contain"
        recyclingKey={testID}
        source={source}
        style={StyleSheet.absoluteFill}
        testID={testID}
        transition={0}
      />
    </View>
  );
}

export function PtiItemArtwork({ itemKey }: { itemKey: string }) {
  const source = ptiItemAsset(itemKey);
  return source === undefined ? null : (
    <PtiArtwork source={source} testID={`pti-item-art-${itemKey}`} />
  );
}

export function PtiStatusArtwork({ mark, size = 32 }: {
  mark: PtiOutcomeMark | 'photo' | null;
  size?: number;
}) {
  return mark === null ? null : (
    <PtiArtwork source={PTI_STATUS_ASSETS[mark]} size={size} testID={`pti-status-art-${mark}`} />
  );
}

export function PtiZoneArtwork({ zone, zones }: { zone: PtiZone; zones: readonly PtiZone[] }) {
  const palette = useMobilePalette();
  const [showMap, setShowMap] = useState(false);
  const source = ptiZoneAsset(zone.key);
  const hasMap = ptiWalkMapMatches(zones);
  if (source === undefined && !hasMap) return null;
  return (
    <View style={styles.zone}>
      {source !== undefined ? (
        <PtiArtwork source={source} wide testID={`pti-zone-art-${zone.key}`} />
      ) : null}
      {hasMap ? (
        <>
          <FieldPressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showMap }}
            onPress={() => setShowMap((shown) => !shown)}
            style={styles.disclosure}
            testID="pti-walk-map-toggle">
            <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.label, { color: palette.muted }]}>
              {showMap ? 'Hide walk overview' : 'Show walk overview'}
            </Text>
          </FieldPressable>
          {showMap ? (
            <View style={styles.overview}>
              <PtiArtwork source={PTI_WALK_MAP} wide testID="pti-walk-map-art" />
              {zones.map((step, index) => (
                <Text
                  key={step.key}
                  maxFontSizeMultiplier={1.8}
                  style={[mobileTypography.meta, { color: palette.ink }]}>
                  {index + 1}. {step.label}
                </Text>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  artwork: { backgroundColor: mobileLightPalette.canvas, flexShrink: 0, alignSelf: 'flex-start' },
  illustration: { borderRadius: mobileRadius.control, borderCurve: 'continuous', overflow: 'hidden' },
  zone: { alignItems: 'stretch' },
  disclosure: { minHeight: 44, justifyContent: 'center', alignSelf: 'stretch' },
  overview: { gap: 6, alignSelf: 'stretch' },
});
