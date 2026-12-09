import { useState } from 'react';
import { Gesture } from 'react-native-gesture-handler';
import {
  runOnJS,
  useAnimatedProps,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import {
  INSPECTION_ZOOM_MAX,
  ULTRA_WIDE_LEVEL,
  ULTRA_WIDE_PINCH_ZONE,
  findUltraWideLens,
  pinchBaseForLevel,
  snapInspectionZoom,
  stepInspectionZoomLevel,
} from './camera-zoom';
import { triggerFieldHaptic } from '@/design/interaction';

/**
 * Owns every piece of camera zoom state: the committed step level, the shared
 * value the preview animates against, the pinch recognizer, the button
 * steppers, and the ultra-wide lens step below the main lens's zoom floor.
 *
 * Extracted from `guided-inspection-camera-screen.tsx` so that screen stays
 * under the LOC ceiling. The rules encoded in the comments below are the two
 * device-only crashes this code already caused — keep them.
 *
 * Ultra-wide: expo-camera's zoom prop bottoms out at the SELECTED lens's 1.0
 * videoZoomFactor, so "wider than default" is a lens switch, not a zoom
 * value. Level -1 selects the back ultra-wide lens (when the device reports
 * one) at zoom 0. The continuous pinch value extends into a virtual negative
 * zone for that step; the camera preview itself never receives a negative
 * zoom — `animatedCameraProps` clamps at 0.
 */
export function useCameraZoom() {
  const [zoomLevel, setZoomLevel] = useState(0);
  const [ultraWideLens, setUltraWideLens] = useState<string | null>(null);
  // Mirrors `zoomLevel` so the zoom buttons can step from the latest value
  // without reading the mid-animation shared value or doing side effects
  // inside a state updater.
  const cameraZoom = useSharedValue(0);
  const pinchStartZoom = useSharedValue(0);

  const minZoomLevel = ultraWideLens === null ? 0 : ULTRA_WIDE_LEVEL;

  // Runs on the JS thread via `runOnJS`, so it may call ordinary module
  // functions that a worklet cannot. Must commit BOTH halves of the snap:
  // updating only `zoomLevel` leaves `cameraZoom` at the continuous pinch
  // value, so a light pinch can land at level 0 with the preview still
  // zoomed — and the zoom-out button (disabled at the floor) goes dead.
  const commitZoomFromPinch = (zoom: number) => {
    const snapped = snapInspectionZoom(zoom, minZoomLevel);
    cameraZoom.set(
      withTiming(pinchBaseForLevel(snapped.level), { duration: 160 })
    );
    setZoomLevel(snapped.level);
  };

  const animatedCameraProps = useAnimatedProps(() => ({
    // The shared value goes negative inside the ultra-wide pinch zone; the
    // camera's zoom prop must not.
    zoom: Math.max(0, cameraZoom.get()),
  }));

  const pinchZoom = Gesture.Pinch()
    .onBegin(() => {
      pinchStartZoom.set(cameraZoom.get());
    })
    .onUpdate((event) => {
      const nextZoom =
        pinchStartZoom.get() + Math.log2(Math.max(event.scale, 0.01)) * 0.08;
      cameraZoom.set(
        Math.min(
          INSPECTION_ZOOM_MAX,
          Math.max(-ULTRA_WIDE_PINCH_ZONE, nextZoom)
        )
      );
    })
    .onEnd(() => {
      // Reanimated 4 runs this on the UI thread as a worklet. Calling a plain
      // JS module function (`inspectionZoomLevel`) here throws inside
      // `WorkletRuntime::runSync`, and an uncaught worklet throw aborts the
      // process instead of surfacing a red box. Hand the raw number to JS and
      // snap it to a level there.
      runOnJS(commitZoomFromPinch)(cameraZoom.get());
    });

  const changeZoom = (direction: 'in' | 'out') => {
    // Step the committed `zoomLevel`, never `cameraZoom.get()`: that shared
    // value is mid-`withTiming` after a previous tap, so reading it snaps the
    // step to the wrong base and repeated taps stop moving (zoom-out got
    // stuck). The animation stays OUTSIDE any state updater — mutating a
    // shared value inside one runs during render and crashes the app.
    const nextLevel = stepInspectionZoomLevel(
      zoomLevel,
      direction,
      minZoomLevel
    );
    if (nextLevel === zoomLevel) return;
    cameraZoom.set(
      withTiming(pinchBaseForLevel(nextLevel), { duration: 160 })
    );
    setZoomLevel(nextLevel);
    void triggerFieldHaptic('selection');
  };

  const resetZoom = () => {
    cameraZoom.set(
      withTiming(pinchBaseForLevel(minZoomLevel), { duration: 180 })
    );
    setZoomLevel(minZoomLevel);
    void triggerFieldHaptic('selection');
  };

  const onAvailableLensesChanged = (lenses: readonly string[]) => {
    const lens = findUltraWideLens(lenses);
    setUltraWideLens(lens);
    // If the ultra-wide lens disappears while selected (camera reconfigure,
    // lens list re-emit without it), fall back to the main lens's widest
    // view instead of leaving the committed level below the new floor.
    // Event handler, not effect or render: mutating a shared value during
    // render crashes, and a state-syncing effect is a lint-banned pattern.
    if (lens === null && zoomLevel <= ULTRA_WIDE_LEVEL) {
      cameraZoom.set(withTiming(0, { duration: 160 }));
      setZoomLevel(0);
    }
  };

  return {
    zoomLevel,
    minZoomLevel,
    // `undefined` lets expo-camera fall back to its default (main wide) lens;
    // it must never be a stale lens name after the list stops reporting one.
    selectedLens:
      zoomLevel <= ULTRA_WIDE_LEVEL && ultraWideLens !== null
        ? ultraWideLens
        : undefined,
    onAvailableLensesChanged,
    animatedCameraProps,
    pinchZoom,
    changeZoom,
    resetZoom,
  };
}
