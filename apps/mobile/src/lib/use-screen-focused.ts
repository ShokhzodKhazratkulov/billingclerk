import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

/**
 * Whether this screen is the one on top of the navigator — true between its
 * focus and its blur, false while another screen covers it and before the
 * first focus.
 *
 * `useFocusEffect` alone answers "run this on focus"; the PTI entry screens
 * need the FACT as a value, because they hand it to a hook (`usePtiDraft`)
 * whose effect must not mint a draft for a screen the driver has already left
 * (D-2026-0910-2: the walk screen, mounted under review → sign → success,
 * minted a phantom draft 23–124 ms after every acknowledgement).
 */
export function useScreenFocused(): boolean {
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );
  return focused;
}
