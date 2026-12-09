import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedProps,
  useSharedValue,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { captureRef } from 'react-native-view-shot';
import { SIGNATURE_INK, SIGNATURE_PAPER } from '../document-surface';
import { useSignatureScrollLock } from '../scroll-lock';
import {
  SIGNATURE_MIN_POINT_DISTANCE,
  SIGNATURE_STROKE_WIDTH,
  hasSignatureInk,
  isFarEnough,
  signaturePathData,
  type SignaturePoint,
  type SignatureStroke,
} from './signature-path';

const AnimatedPath = Animated.createAnimatedComponent(Path);

export interface SignaturePadHandle {
  capture: () => Promise<string>;
  clear: () => void;
  hasInk: () => boolean;
}

/**
 * The signing surface (C-75 / D-2026-0909-1).
 *
 * The owner could "hardly sign" on a real phone while every gate stayed green.
 * The pad was a JS `PanResponder` inside `FieldScreen`, which IS a `ScrollView`.
 * Three compounding faults:
 *
 *  1. It never set `onPanResponderTerminationRequest: () => false`, and the
 *     responder system grants termination by default — so the scroll view took
 *     the touch on any vertical travel (every ascender and descender): the page
 *     scrolled and the stroke truncated. Synthetic Simulator swipes never race
 *     the native recognizer, which is why the Simulator gate signed fine.
 *  2. `setPaths(...)` ran on every `onPanResponderMove` — a full React render
 *     and SVG remount per touch sample, so ink lagged and points dropped.
 *  3. Straight `L` segments between raw samples, on a 152pt strip.
 *
 * What replaces it: one `Gesture.Pan()` whose in-progress stroke lives in a
 * Reanimated shared value and renders through an animated `Path`, so a stroke
 * costs ZERO React renders; quadratic-midpoint smoothing from the pure
 * `signature-path` module; and, wherever a scrolling ancestor still exists,
 * both halves of the scroll defence (see `../scroll-lock.tsx`).
 *
 * Nothing but paper and ink is drawn INSIDE `canvasRef`: hints, baselines and
 * captions are the caller's siblings, because `captureRef` photographs this
 * view and the old pad's "Sign with your finger" hint went into the PNG.
 */
export const SignaturePad = forwardRef<
  SignaturePadHandle,
  {
    accessibilityLabel: string;
    /** Message thrown by `capture()` with nothing drawn — the caller owns the wording. */
    requiredMessage: string;
    /**
     * D2-7. A screen's primary must be disabled until the pad has ink, and
     * `hasInk()` is a ref read — a value React never re-renders on. The pad
     * reports the empty↔drawn transition, and only the transition, so a
     * signature is never a stroke-rate state-update storm.
     */
    onInkChange?: (hasInk: boolean) => void;
    style?: StyleProp<ViewStyle>;
  }
>(function SignaturePad(
  { accessibilityLabel, onInkChange, requiredMessage, style },
  ref
) {
  const canvasRef = useRef<View>(null);
  const [strokes, setStrokes] = useState<readonly SignatureStroke[]>([]);
  const { scrollRef, setScrollLocked } = useSignatureScrollLock();
  const reportedInk = useRef(false);
  const reportInk = useCallback(
    (hasInk: boolean) => {
      if (reportedInk.current === hasInk) return;
      reportedInk.current = hasInk;
      onInkChange?.(hasInk);
    },
    [onInkChange]
  );

  // The stroke under the finger, on the UI thread. A shared value, never React
  // state: fault (2) above was one `setState` per touch sample.
  const livePoints = useSharedValue<SignaturePoint[]>([]);
  const liveProps = useAnimatedProps(() => ({
    d: signaturePathData(livePoints.get()),
  }));

  const beginStroke = useCallback(() => {
    setScrollLocked(true);
  }, [setScrollLocked]);

  const endStroke = useCallback(
    (points: SignaturePoint[]) => {
      setScrollLocked(false);
      if (points.length === 0) return;
      setStrokes((current) => [...current, points]);
      reportInk(true);
    },
    [reportInk, setScrollLocked]
  );

  const draw = useMemo(() => {
    const pan = Gesture.Pan()
      // Android's default activation is `scaledTouchSlop` and iOS's is UIPan
      // hysteresis; both eat the first millimetres of a stroke and swallow a
      // tap entirely. A signature has no slop budget.
      .minDistance(0)
      // A palm or a second finger fails the gesture instead of teleporting the
      // stroke to the midpoint of the two touches.
      .maxPointers(1)
      .averageTouches(true)
      // A letter that runs past the edge of the pad clips; it is not cancelled.
      .shouldCancelWhenOutside(false)
      .onBegin((event) => {
        // One point is a `M x y L x y` — a zero-length line that
        // `strokeLinecap="round"` draws as the dot a tap should leave. Starting
        // here (touch-down, before activation) is also what makes a dot
        // possible at all: `onStart` would never fire for a touch that does
        // not move.
        livePoints.set([{ x: event.x, y: event.y }]);
        // Once per stroke, never per sample: freeze the scrolling ancestor for
        // as long as the finger is down.
        runOnJS(beginStroke)();
      })
      .onUpdate((event) => {
        const points = livePoints.get();
        const previous = points.length > 0 ? points[points.length - 1] : null;
        const next = { x: event.x, y: event.y };
        if (!isFarEnough(previous, next, SIGNATURE_MIN_POINT_DISTANCE)) return;
        livePoints.set([...points, next]);
      })
      // `onFinalize`, not `onEnd`: it also runs when the gesture is cancelled
      // or never activates, so a dot and an interrupted stroke are both kept.
      .onFinalize(() => {
        runOnJS(endStroke)(livePoints.get());
      });
    // The whole point of the relation: the scroll view's own recognizer must
    // WAIT for this pan to fail, and with `minDistance(0)` it never does.
    // `simultaneousWithExternalGesture` would let both run — the page would
    // still scroll under the pen — and `requireExternalGestureToFail` reverses
    // the dependency so the PAD would be the one waiting.
    //
    // F5: this takes NO cast, and that is the point. `GestureRef` accepts a ref
    // to a gesture or to a gesture-handler COMPONENT; a ref to React Native's
    // `ScrollView` instance is neither, and RNGH would resolve it to -1 and
    // drop the relation without a word. `FieldScreen` publishes the
    // gesture-handler `ScrollView`, whose type satisfies `GestureRef` and whose
    // ref carries the `handlerTag` the relation is built from — so the compiler
    // now refuses the shape that used to fail silently at runtime.
    return scrollRef ? pan.blocksExternalGesture(scrollRef) : pan;
  }, [beginStroke, endStroke, livePoints, scrollRef]);

  useImperativeHandle(
    ref,
    () => ({
      capture: async () => {
        if (!hasSignatureInk(strokes)) throw new Error(requiredMessage);
        return captureRef(canvasRef as RefObject<View>, {
          format: 'png',
          quality: 1,
          result: 'tmpfile',
        });
      },
      clear: () => {
        setStrokes([]);
        livePoints.set([]);
        reportInk(false);
      },
      hasInk: () => hasSignatureInk(strokes),
    }),
    [livePoints, reportInk, requiredMessage, strokes]
  );

  return (
    <GestureDetector gesture={draw}>
      <View
        ref={canvasRef}
        accessibilityLabel={accessibilityLabel}
        collapsable={false}
        style={[styles.canvas, style]}>
        {/* Absolutely filled rather than `height="100%"`: a pad sized by a
            MINIMUM has an indefinite content box, against which a percentage
            height resolves to `auto` — measured on the Simulator, that let the
            canvas grow to ~530pt instead of its 120pt floor. An absolute child
            contributes nothing to layout. */}
        <Svg style={StyleSheet.absoluteFill}>
          {strokes.map((stroke, index) => (
            <Path
              d={signaturePathData(stroke)}
              fill="none"
              key={index}
              stroke={SIGNATURE_INK}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={SIGNATURE_STROKE_WIDTH}
            />
          ))}
          <AnimatedPath
            animatedProps={liveProps}
            fill="none"
            stroke={SIGNATURE_INK}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={SIGNATURE_STROKE_WIDTH}
          />
        </Svg>
      </View>
    </GestureDetector>
  );
});

const styles = StyleSheet.create({
  canvas: { backgroundColor: SIGNATURE_PAPER, overflow: 'hidden' },
});
