import { Image } from 'expo-image';
import { SymbolView, type SFSymbol } from '@/components/symbol-view';
import { StyleSheet, View } from 'react-native';
import type {
  FrameViewValue,
  PhotoAngle,
} from '@billingclerk/shared/inspection-shared';
import type { FrameBodyType } from '@billingclerk/shared/vehicle-frames-paths';

import { cameraFrameView } from '@/inspection/guided-camera-contract';
// The sixteen static requires moved to frame-assets.ts so the condition diagram
// renders from the SAME table. Two tables drift, and a drifted outline puts a
// mark on the wrong panel of a signed document.
import { FRAME_ASSETS } from './frame-assets';

const EVIDENCE_SYMBOLS: Record<
  Exclude<PhotoAngle, FrameViewValue>,
  SFSymbol
> = {
  odometer: 'gauge.with.dots.needle.50percent',
  keys: 'key.fill',
  vin: 'barcode.viewfinder',
};

function evidenceSymbol(angle: PhotoAngle): SFSymbol | null {
  switch (angle) {
    case 'odometer':
    case 'keys':
    case 'vin':
      return EVIDENCE_SYMBOLS[angle];
    case 'left':
    case 'front':
    case 'right':
    case 'rear':
    case 'top':
      return null;
  }
}

export function InspectionCameraGuide({
  angle,
  bodyType = 'sedan',
  color,
  compact = false,
}: {
  angle: PhotoAngle;
  bodyType?: FrameBodyType;
  color: string;
  compact?: boolean;
}) {
  const frameView = cameraFrameView(angle);

  if (!frameView) {
    if (!compact) return null;
    const symbol = evidenceSymbol(angle);
    if (!symbol) return null;
    return (
      <View accessibilityElementsHidden style={styles.symbol}>
        <SymbolView
          name={symbol}
          size={28}
          tintColor={color}
        />
      </View>
    );
  }

  const sourceView = frameView === 'right' ? 'left' : frameView;
  return (
    <View
      accessibilityElementsHidden
      style={[
        styles.frame,
        frameView === 'right' && styles.frameMirrored,
      ]}>
      <Image
        contentFit="contain"
        source={FRAME_ASSETS[bodyType][sourceView]}
        style={styles.image}
        tintColor={color}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', height: '100%' },
  frameMirrored: { transform: [{ scaleX: -1 }] },
  image: { width: '100%', height: '100%' },
  symbol: {
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
