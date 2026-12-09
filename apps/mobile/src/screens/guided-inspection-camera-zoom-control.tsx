import { Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';

import { FieldPressable, useMobilePalette } from '@/design';
import { INSPECTION_ZOOM_STEPS } from '@/inspection/camera-zoom';

import { guidedCameraStyles as styles } from './guided-inspection-camera-screen.styles';

/** Extracted from the camera screen unchanged, to keep that file under the
 *  600-LOC ratchet once the condition surface lands beside it. */
export function CameraZoomControl({
  changeZoom,
  minZoomLevel,
  resetZoom,
  zoomLevel,
}: {
  changeZoom: (direction: 'in' | 'out') => void;
  minZoomLevel: number;
  resetZoom: () => void;
  zoomLevel: number;
}) {
  const palette = useMobilePalette();
  const atMin = zoomLevel === minZoomLevel;
  const atMax = zoomLevel === INSPECTION_ZOOM_STEPS.length - 1;
  return (
    <View
      accessibilityLabel={`Zoom level ${zoomLevel - minZoomLevel + 1} of ${
        INSPECTION_ZOOM_STEPS.length - minZoomLevel
      }`}
      style={[
        styles.zoomControl,
        { backgroundColor: palette.mediaScrim, borderColor: palette.instrumentLine },
      ]}>
      <FieldPressable
        accessibilityLabel="Zoom out"
        accessibilityRole="button"
        accessibilityState={{ disabled: atMin }}
        disabled={atMin}
        hitSlop={6}
        onPress={() => changeZoom('out')}
        style={(state) => [
          styles.zoomButton,
          { opacity: atMin ? 0.35 : state.pressed ? 0.65 : 1 },
        ]}>
        <SymbolView name="minus.magnifyingglass" size={20} tintColor={palette.onMedia} />
      </FieldPressable>
      <FieldPressable
        accessibilityHint="Returns camera zoom to its widest view"
        accessibilityLabel="Reset zoom"
        accessibilityRole="button"
        onPress={resetZoom}
        style={(state) => [styles.zoomReadout, { opacity: state.pressed ? 0.65 : 1 }]}>
        <Text style={[styles.zoomLabel, { color: palette.onMedia }]}>
          {zoomLevel < 0 ? '0.5×' : 'Zoom'}
        </Text>
        <View style={styles.zoomLevels} pointerEvents="none">
          {Array.from(
            { length: INSPECTION_ZOOM_STEPS.length - minZoomLevel },
            (_, index) => (
              <View
                key={index}
                style={[
                  styles.zoomLevel,
                  {
                    // Midnight camera chassis: the instrument tone, not the
                    // light-canvas action colour.
                    backgroundColor:
                      index <= zoomLevel - minZoomLevel
                        ? palette.instrumentAction
                        : palette.instrumentLine,
                  },
                ]}
              />
            )
          )}
        </View>
      </FieldPressable>
      <FieldPressable
        accessibilityLabel="Zoom in"
        accessibilityRole="button"
        accessibilityState={{ disabled: atMax }}
        disabled={atMax}
        hitSlop={6}
        onPress={() => changeZoom('in')}
        style={(state) => [
          styles.zoomButton,
          { opacity: atMax ? 0.35 : state.pressed ? 0.65 : 1 },
        ]}>
        <SymbolView name="plus.magnifyingglass" size={20} tintColor={palette.onMedia} />
      </FieldPressable>
    </View>
  );
}
