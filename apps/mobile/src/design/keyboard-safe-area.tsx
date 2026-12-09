import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  LayoutAnimation,
  Platform,
  View,
  type EventSubscription,
  type KeyboardEvent,
  type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  keyboardSafeBottomPadding,
  reportedKeyboardHeight,
} from './keyboard-safe-contract';

/**
 * Tracks the software keyboard's height in points, 0 when hidden — and
 * ALWAYS 0 on Android, where `adjustResize` already shrinks the window
 * itself and this app's own padding must not double it (see
 * `reportedKeyboardHeight` in `keyboard-safe-contract.ts`).
 *
 * Same event wiring `KeyboardAvoidingView` itself uses (`keyboardWillShow` /
 * `keyboardWillHide` on iOS so an undocked/floating/split keyboard's
 * `keyboardWillChangeFrame` noise never reaches this, `keyboardDidShow` /
 * `keyboardDidHide` on Android) — see `keyboard-safe-contract.ts` for why the
 * padding MATH deliberately does not reuse that component's own algorithm.
 * The Android listeners still run (so `setHeight(0)` on an Android show
 * event is a harmless no-op, not a removed code path) to keep this one
 * unified effect rather than a platform-forked one; only the reported VALUE
 * and the animation differ.
 */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  const reduceMotionRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) reduceMotionRef.current = enabled;
    });
    const motionSubscription = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        reduceMotionRef.current = enabled;
      }
    );

    const applyHeight = (rawNext: number, event?: KeyboardEvent) => {
      const next = reportedKeyboardHeight(Platform.OS, rawNext);
      // iOS-only: Android never has a real height change to animate (it is
      // always 0, adjustResize already did the work), and the OS's own
      // window resize on Android has its own transition — this app must not
      // layer a second, unrelated one on top of it.
      if (Platform.OS === 'ios' && !reduceMotionRef.current) {
        LayoutAnimation.configureNext({
          duration: event?.duration && event.duration > 10 ? event.duration : 160,
          update: {
            duration: event?.duration && event.duration > 10 ? event.duration : 160,
            type:
              (event?.easing && LayoutAnimation.Types[event.easing]) ||
              LayoutAnimation.Types.keyboard,
          },
        });
      }
      setHeight(next);
    };

    const subscriptions: EventSubscription[] =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillHide', () => applyHeight(0)),
            Keyboard.addListener('keyboardWillShow', (event) =>
              applyHeight(event.endCoordinates?.height ?? 0, event)
            ),
          ]
        : [
            Keyboard.addListener('keyboardDidHide', () => applyHeight(0)),
            Keyboard.addListener('keyboardDidShow', (event) =>
              applyHeight(event.endCoordinates?.height ?? 0, event)
            ),
          ];

    return () => {
      mounted = false;
      motionSubscription.remove();
      subscriptions.forEach((subscription) => subscription.remove());
    };
  }, []);

  return height;
}

/**
 * The bottom padding a composer/footer needs right now. `tabBarHeight` only
 * matters for a screen rendered directly under a visible NativeTabs bar —
 * see `keyboard-safe-contract.ts` for why every composer in this app is 0
 * today and why the parameter still exists.
 */
export function useKeyboardSafeBottomPadding(tabBarHeight = 0): number {
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  return keyboardSafeBottomPadding({
    keyboardHeight,
    insetsBottom: insets.bottom,
    tabBarHeight,
  });
}

/**
 * Drop-in replacement for `KeyboardAvoidingView behavior="padding"` that
 * pads by the keyboard's real height instead of a hand-picked
 * `keyboardVerticalOffset`. Wrap the bottom-anchored container that holds
 * both the scrolling content and the fixed composer/footer — same shape as
 * the `KeyboardAvoidingView` it replaces, so most call sites are a one-line
 * swap.
 */
export function KeyboardSafeView({
  style,
  tabBarHeight = 0,
  ...props
}: ViewProps & { tabBarHeight?: number }) {
  const paddingBottom = useKeyboardSafeBottomPadding(tabBarHeight);
  return <View style={[style, { paddingBottom }]} {...props} />;
}
