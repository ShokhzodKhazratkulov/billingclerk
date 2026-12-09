import {
  createContext,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
// The gesture-handler ScrollView, deliberately: the ref this module publishes
// is the one a pad passes to `blocksExternalGesture`, and only RNGH's wrapper
// puts the `handlerTag` on it that makes that relation resolve (F5). Typing it
// against React Native's ScrollView is how the container and the ref would
// quietly drift apart again.
import type { ScrollView } from 'react-native-gesture-handler';

/**
 * C-75 — a touch surface that competes with its scrolling parent.
 *
 * The signature pad lives inside `FieldScreen`, a plain React Native
 * `ScrollView`. On a real phone every signing stroke has vertical travel, so
 * the scroll view kept claiming the touch mid-stroke: the page scrolled and
 * the stroke broke. (Synthetic Simulator swipes never raced it, which is why
 * the Simulator gate signed fine and the owner could "hardly sign".)
 *
 * Two independent mechanisms close it, and the pad uses both:
 *
 * 1. `scrollRef` — the container publishes its own `ScrollView` so a pad can
 *    declare `blocksExternalGesture(scrollRef)`. That is the gesture-handler
 *    relation that makes the scroll view WAIT for the pad's pan instead of
 *    racing it; `simultaneousWithExternalGesture` would let both run (the page
 *    would still scroll under the pen), and `requireExternalGestureToFail`
 *    points the dependency the wrong way.
 * 2. `setScrollLocked` — a belt-and-braces `scrollEnabled={false}` for as long
 *    as a stroke (or the signing sheet) is live, so even a platform that
 *    resolves the gesture relation differently cannot scroll the form away.
 *
 * The default value is a no-op with a null ref, so a pad rendered outside any
 * scrolling container (the design gallery, a modal) works untouched.
 */
export type SignatureScrollLock = {
  readonly scrollRef: RefObject<ScrollView | null> | null;
  readonly setScrollLocked: (locked: boolean) => void;
};

const NO_SCROLLING_PARENT: SignatureScrollLock = {
  scrollRef: null,
  setScrollLocked: () => {},
};

const SignatureScrollLockContext =
  createContext<SignatureScrollLock>(NO_SCROLLING_PARENT);

/** Read by a pad. Never null — see `NO_SCROLLING_PARENT`. */
export function useSignatureScrollLock(): SignatureScrollLock {
  return useContext(SignatureScrollLockContext);
}

/**
 * Owned by the scrolling container. `scrollLocked` re-renders the container
 * exactly twice per stroke (locked, unlocked) — never per touch sample.
 */
export function useScrollLockOwner(): {
  lock: SignatureScrollLock;
  scrollLocked: boolean;
  scrollRef: RefObject<ScrollView | null>;
} {
  const scrollRef = useRef<ScrollView | null>(null);
  const [scrollLocked, setScrollLocked] = useState(false);
  const lock = useMemo<SignatureScrollLock>(
    () => ({ scrollRef, setScrollLocked }),
    [scrollRef, setScrollLocked]
  );
  return { lock, scrollLocked, scrollRef };
}

export function SignatureScrollLockProvider({
  children,
  value,
}: {
  children: ReactNode;
  value: SignatureScrollLock;
}) {
  return (
    <SignatureScrollLockContext.Provider value={value}>
      {children}
    </SignatureScrollLockContext.Provider>
  );
}
