import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Keyboard, Platform, TextInput, View } from 'react-native';
import type { ScrollView } from 'react-native-gesture-handler';

/** Only the keyboard overlap the Android window has not already removed. */
export function remainingKeyboardOverlap(viewY: number, height: number, keyboardY: number | null): number {
  if (keyboardY === null || ![viewY, height, keyboardY].every(Number.isFinite) || height <= 0) return 0;
  return Math.min(height, Math.max(0, viewY + height - keyboardY));
}

/** Android edge-to-edge windows may retain their full height with adjustResize.
 * Measure the actual outer viewport so resized windows never receive a second
 * keyboard-sized inset. The inner native scroll view then has a usable viewport. */
export function useAndroidFormKeyboard(scrollRef: RefObject<ScrollView | null>) {
  const viewRef = useRef<View>(null);
  const keyboardY = useRef<number | null>(null);
  const viewportY = useRef(0);
  const revision = useRef(0);
  const frame = useRef<number | null>(null);
  const [paddingBottom, setPaddingBottom] = useState(0);
  const revealFocused = useCallback(() => {
    if (Platform.OS !== 'android' || keyboardY.current === null) return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const focused = TextInput.State.currentlyFocusedInput();
      const nativeScroll = scrollRef.current?.getNativeScrollRef();
      // Background routes also receive keyboard events. Only the owning native
      // subtree may measure this input; detached refs cannot provide geometry.
      if (focused?.isConnected && nativeScroll?.isConnected && nativeScroll.contains(focused) && keyboardY.current !== null) {
        // RN measures the input in content coordinates, while keyboard Y is
        // in window coordinates. Include the measured native header offset.
        scrollRef.current?.scrollResponderScrollNativeHandleToKeyboard(focused, viewportY.current + 16, true);
      }
    });
  }, [scrollRef]);
  const measure = useCallback(() => {
    if (Platform.OS !== 'android') return;
    const observed = revision.current;
    viewRef.current?.measureInWindow((_x, y, _width, height) => {
      if (observed !== revision.current) return;
      viewportY.current = y;
      setPaddingBottom(remainingKeyboardOverlap(y, height, keyboardY.current));
    });
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      revision.current += 1;
      keyboardY.current = event.endCoordinates.screenY;
      measure();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      revision.current += 1;
      keyboardY.current = null;
      setPaddingBottom(0);
    });
    keyboardY.current = Keyboard.metrics()?.screenY ?? null;
    measure();
    return () => {
      revision.current += 1;
      show.remove();
      hide.remove();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [measure]);
  return { viewRef, paddingBottom, measure, revealFocused };
}
