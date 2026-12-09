import { Platform, StatusBar, StyleSheet, View } from 'react-native';
// F5. The gesture-handler `ScrollView`, NOT React Native's. It is the same
// native scroll view wrapped in a `NativeViewGestureHandler`, and the wrapper
// is what puts a `handlerTag` on the ref it hands back
// (`createNativeWrapper`'s `useImperativeHandle`: `_ref.current.handlerTag =
// node.handlerTag`). Without that tag the pad's
// `blocksExternalGesture(scrollRef)` is INERT: RNGH's
// `convertToHandlerTag` resolves a tagless ref to -1 and
// `extractValidHandlerTags` filters it out with `tag > 0` — silently, with no
// warning. Every prop and behaviour below is unchanged; RNGH's ScrollView
// takes React Native's props plus the native-handler ones.
import { ScrollView } from 'react-native-gesture-handler';
import { useContext, type ComponentProps } from 'react';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { screenTopInset } from './containers';
import { useMobilePalette } from './foundation';
import { SignatureScrollLockProvider, useScrollLockOwner } from './scroll-lock';
import { useAndroidFormKeyboard } from './android-form-keyboard';

/**
 * The scrolling screen body.
 *
 * Top inset (slop wave A1): the arithmetic lives in `screenTopInset`
 * (`containers.ts`) — read its comment for the measurement. Whether this
 * screen sits under a native header is not guessed and is not a prop the
 * caller has to remember: the navigator publishes it. Expo Router's native
 * stack provides `HeaderHeightContext` with the real header height, or with
 * the parent's height (0) when a screen is rendered `headerShown={false}` —
 * so a tab root reads 0 and pads itself, a pushed screen reads a real height
 * and pads nothing, and neither call site changes.
 *
 * Padding alone would only MOVE the first row down; content scrolled up would
 * still travel under the clock. The scrim — an absolutely positioned
 * canvas-coloured strip of exactly the inset height, drawn above the scroll
 * view — is what actually masks it.
 *
 * Scroll lock (C-75): this screen is also the container a drawing surface
 * fights with. It publishes its own `ScrollView` and a lock through
 * `SignatureScrollLockProvider` so a pad can both claim the touch
 * (`blocksExternalGesture`) and freeze the page for the length of a stroke.
 * See `scroll-lock.tsx` for why both are needed, and the import note below for
 * why the scroll view has to be the gesture-handler one for the first of them
 * to do anything.
 */
export function FieldScreen({
  children,
  contentContainerStyle,
  scrollEnabled = true,
  style,
  onLayout,
  ...props
}: ComponentProps<typeof ScrollView>) {
  const palette = useMobilePalette();
  const insets = useSafeAreaInsets();
  const headerHeight = useContext(HeaderHeightContext);
  const { lock, scrollLocked, scrollRef } = useScrollLockOwner();
  const { viewRef, paddingBottom, measure, revealFocused } = useAndroidFormKeyboard(scrollRef);
  const topInset = screenTopInset({
    androidStatusBarHeight: StatusBar.currentHeight,
    hasNativeHeader: (headerHeight ?? 0) > 0,
    platformOS: Platform.OS,
    safeAreaTop: insets.top,
  });
  const flattened = StyleSheet.flatten(contentContainerStyle) ?? {};
  const effectiveContentContainerStyle =
    topInset > 0
      ? [
          contentContainerStyle,
          {
            paddingTop:
              ((flattened.paddingTop as number | undefined) ?? 0) + topInset,
          },
        ]
      : contentContainerStyle;

  return (
    <View ref={viewRef} onLayout={measure} style={[styles.screen, { paddingBottom }]}>
      <ScrollView
        {...props}
        // We pad ourselves whenever there is no native bar to key off, so the
        // platform must not adjust as well — `never` stops the two stacking.
        contentInsetAdjustmentBehavior={topInset > 0 ? 'never' : 'automatic'}
        contentContainerStyle={effectiveContentContainerStyle}
        ref={scrollRef}
        onLayout={(event) => { onLayout?.(event); revealFocused(); }}
        scrollEnabled={scrollEnabled && !scrollLocked}
        style={[styles.screen, { backgroundColor: palette.canvas }, style]}
        // Wave 6 (keyboard-safe composers): every full-route form on this
        // screen puts its primary action INSIDE the scroll, not in a fixed
        // footer, so the fix here is native iOS keyboard-inset handling
        // rather than the `KeyboardSafeView` padding used for a fixed
        // bottom-anchored composer/footer (see `keyboard-safe-area.tsx`).
        // `automaticallyAdjustKeyboardInsets` shrinks the scrollable content
        // inset by the keyboard's height and scrolls the focused input into
        // view; `keyboardShouldPersistTaps="handled"` lets a tap on a button
        // or chip reveal itself/register in one tap instead of first
        // dismissing the keyboard.
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled">
        <SignatureScrollLockProvider value={lock}>
          {children}
        </SignatureScrollLockProvider>
      </ScrollView>
      {topInset > 0 ? (
        <View
          pointerEvents="none"
          style={[
            styles.statusBarMask,
            { height: topInset, backgroundColor: palette.canvas },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  statusBarMask: { position: 'absolute', top: 0, left: 0, right: 0 },
});
