/**
 * How much bottom padding a bottom-anchored composer/footer needs right now,
 * given the software keyboard's real height and what this screen already
 * reserves at the bottom at rest.
 *
 * Deliberately NOT `KeyboardAvoidingView`'s own `behavior="padding"` algorithm.
 * That component compares the keyboard's SCREEN-absolute `screenY` to the
 * avoiding view's `onLayout` frame, which React Native reports relative to
 * the nearest parent, not the window — so any native chrome above the view
 * (a header) that the RN tree cannot see itself sitting under has to be
 * supplied by hand as `keyboardVerticalOffset`. Wave 6's defect was exactly
 * that mismatch: `conversation-screen.tsx` hardcoded
 * `keyboardVerticalOffset={88}`, which under-corrected by 16pt on the
 * Simulator's Dynamic Island device (measured: composer row bottom edge at
 * 555pt with the keyboard's own top edge, suggestion bar included, at
 * 539pt — see `repro-01-keyboard-covers.png` in the wave-6 report) and is
 * off by a different amount on every other header height / device.
 *
 * This formula needs no header height, no tab-bar hook (NativeTabs has no
 * `useBottomTabBarHeight`), and no measured window position: the keyboard's
 * own reported height is already an absolute physical measurement of how
 * many points at the very bottom of the screen it covers, independent of
 * where the composer sits in the tree.
 */

/**
 * Whether a raw `endCoordinates.height` from a keyboard event should be
 * reported as this screen's keyboard height, or discarded to 0.
 *
 * Android-only rule (C-14 shape — a mechanism tuned against one runtime's
 * semantics applied unchanged to a second runtime with different native
 * behaviour, and nothing local exercises the second runtime to catch it).
 * `apps/mobile/app.json` sets no `android.softwareKeyboardLayoutMode`, so
 * Expo's default `resize` (`adjustResize`) applies: the OS already SHRINKS
 * the window itself when the keyboard shows, before a single line of this
 * app's JS runs. The pre-wave-6 code did nothing keyboard-related on
 * Android at all (`behavior={Platform.OS === 'ios' ? 'padding' : undefined}`
 * — `undefined` renders `KeyboardAvoidingView` as a plain, inert `View`) and
 * relied on `adjustResize` alone, correctly. Reporting the real keyboard
 * height on Android and ALSO padding by it would double-count: the window
 * already shrank by one keyboard height, then this app's own padding would
 * push the composer up by a second one, leaving it floating a full keyboard
 * above the actual keyboard. No Android device was available to measure
 * this wave, so the rule preserves the OLD (correct, unmeasured-because-
 * untouched) Android behaviour exactly rather than guessing a corrected
 * offset: iOS passes its measured height through, Android always reports 0
 * and leaves the whole job to `adjustResize`.
 */
export function reportedKeyboardHeight(
  os: 'ios' | 'android' | string,
  endHeight: number
): number {
  return os === 'android' ? 0 : endHeight;
}

export interface KeyboardSafeInsets {
  /** Height of the software keyboard in points; 0 when hidden. A floating,
   *  split, or undocked keyboard must be normalized to 0 by the caller
   *  before this is invoked — it does not sit flush with the screen's
   *  bottom edge, so it must not push the composer. */
  keyboardHeight: number;
  /** The device's safe-area bottom inset (home indicator / gesture bar). */
  insetsBottom: number;
  /** Height of a NativeTabs bar visible BENEATH this screen's content, 0
   *  when the screen has no visible tab bar. Every bottom-anchored composer
   *  in this app today is either a screen pushed on the root Stack or
   *  content inside a `Modal`, both of which sit above/over any tab bar —
   *  so this is 0 in every current call site — but the contract stays
   *  honest for the next screen that composes directly on a visible tab. A
   *  visible tab bar already extends the home-indicator inset into its own
   *  background, so it SUPERSEDES `insetsBottom` rather than adding to it. */
  tabBarHeight?: number;
}

/**
 * The bottom padding to apply right now. Works uniformly whether the
 * keyboard is hidden (returns the resting safe-area/tab-bar reservation) or
 * showing (returns the keyboard's own height, which always dominates the
 * resting reservation in practice).
 */
export function keyboardSafeBottomPadding({
  keyboardHeight,
  insetsBottom,
  tabBarHeight = 0,
}: KeyboardSafeInsets): number {
  const resting = Math.max(nonNegativeFinite(insetsBottom), nonNegativeFinite(tabBarHeight));
  const keyboard = nonNegativeFinite(keyboardHeight);
  return Math.max(keyboard, resting);
}

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}
