import { forwardRef, useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { mobileRadius, mobileTypography, type MobilePalette } from '../foundation';
import { SignaturePad, type SignaturePadHandle } from './signature-pad';

export interface SignatureFieldHandle {
  capture: () => Promise<string>;
  clear: () => void;
  hasInk: () => boolean;
}

/**
 * The INLINE signing field, still used by the eBOL inspection sign step
 * (`inspection-screen.tsx` / `inspection-step-content.tsx`, two pads: signer
 * and driver). PTI signs on its own full-screen landscape route now
 * (`screens/pti-sign-screen.tsx`); those two pads migrate to the same route
 * with a `role` param in a later slice.
 *
 * Until then this is not left broken: the drawing surface underneath is the
 * rebuilt `SignaturePad`, so both pads get the gesture-handler pan, the
 * UI-thread stroke and the scroll lock that C-75 is about. What is still true
 * of an inline pad — a smaller surface inside a scrolling form — is why the
 * migration is queued rather than closed.
 *
 * The hint sits BELOW the pad, outside the captured view: `captureRef`
 * photographs the canvas, and the old pad's centred "Sign with your finger"
 * went straight into the signature PNG.
 */
export const SignatureField = forwardRef<
  SignatureFieldHandle,
  {
    label: string;
    /** See `SignaturePad` — the empty↔drawn transition only, never per stroke. */
    onInkChange?: (hasInk: boolean) => void;
    palette: MobilePalette;
  }
>(function SignatureField({ label, onInkChange, palette }, ref) {
  const [inked, setInked] = useState(false);
  const handleInk = useCallback(
    (hasInk: boolean) => {
      setInked(hasInk);
      onInkChange?.(hasInk);
    },
    [onInkChange]
  );
  const padRef = useRef<SignaturePadHandle>(null);

  return (
    <View style={styles.wrapper}>
      <View style={styles.labelRow}>
        <Text maxFontSizeMultiplier={1.8} style={[styles.label, { color: palette.ink }]}>
          {label}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => padRef.current?.clear()}
          style={styles.clear}>
          {/* D2-11: `muted`, not the action hue. Clear sat in Electric Blue
              a thumb's width from the blue Finish primary — the one thing
              to tap and the thing that erases a signature, in one colour. */}
          <Text maxFontSizeMultiplier={1.8} style={[styles.clearText, { color: palette.muted }]}>
            Clear
          </Text>
        </Pressable>
      </View>
      <SignaturePad
        accessibilityLabel={`${label} drawing area`}
        onInkChange={handleInk}
        ref={(instance) => {
          padRef.current = instance;
          if (typeof ref === 'function') ref(instance);
          else if (ref) ref.current = instance;
        }}
        requiredMessage={`${label} is required.`}
        style={[styles.canvas, { borderColor: palette.line }]}
      />
      {inked ? null : (
        <Text maxFontSizeMultiplier={1.8} style={[styles.hint, { color: palette.faint }]}>
          Sign with your finger
        </Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: { gap: 9 },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  // Migrated to canonical roles (§F): `bodyStrong` and `label` are the
  // nearest matches to the three local literals this file carried.
  label: { ...mobileTypography.bodyStrong },
  clear: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 9 },
  clearText: { ...mobileTypography.label },
  canvas: {
    height: 200,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
  },
  hint: { ...mobileTypography.label, textAlign: 'center' },
});
