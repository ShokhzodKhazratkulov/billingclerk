import { useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  FieldAction,
  FieldAlert,
  FieldPressable,
  SignaturePad,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
  type SignaturePadHandle,
} from '@/design';
import type { PtiType } from '@/pti/pti-domain';
import { stagePtiSignature } from '@/pti/pti-repository';
import { usePtiDraft } from '@/pti/use-pti-draft';
import { captureAndSavePtiLocation } from '@/pti/pti-location';

/**
 * The PTI signing step (C-75 item 3): a dedicated full-screen landscape route,
 * not a pad embedded in the review form.
 *
 * Why a route and not an inline field: the inline pad was 152pt inside
 * `FieldScreen`'s `ScrollView`, and the scroll view won every stroke with
 * vertical travel. There is deliberately NO `ScrollView` on this route — the
 * pad is the screen, so nothing can compete for the touch, and landscape gives
 * a signature the width it needs (`_layout.tsx` sets `orientation: 'landscape'`
 * and `presentation: 'fullScreenModal'` here, the same mechanism
 * `inspection/[id]/camera` uses).
 *
 * The pad paints white paper and carbon ink in both colour schemes: the PNG is
 * a document that ends up in a BOL, not a piece of UI (`document-surface.ts`).
 * The baseline and the hint are SIBLINGS of the pad, never children — the old
 * pad drew its hint inside the view `captureRef` photographs, so "Sign with
 * your finger" was part of the signature.
 */
export function PtiSignScreen({ type }: { type: PtiType }) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { draft, ready } = usePtiDraft(type);
  const padRef = useRef<SignaturePadHandle>(null);
  const [inked, setInked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = type === 'PreTrip' ? 'Pre-trip inspection' : 'Post-trip inspection';

  const done = async () => {
    if (!draft) return;
    setError(null);
    setSaving(true);
    try {
      const uri = await padRef.current!.capture();
      await stagePtiSignature(draft, uri);
      await captureAndSavePtiLocation(draft);
      router.back();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'The signature could not be saved.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: palette.canvas }]}>
      <View style={styles.toolbar}>
        <FieldPressable
          accessibilityHint="Returns to the review without saving this signature"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => router.back()}
          style={styles.toolbarAction}>
          <Text
            maxFontSizeMultiplier={1.6}
            style={[mobileTypography.label, { color: palette.ink }]}>
            Cancel
          </Text>
        </FieldPressable>
        <Text
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
          style={[mobileTypography.label, styles.toolbarTitle, { color: palette.muted }]}>
          {label} · driver signature
        </Text>
        <FieldPressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => {
            padRef.current?.clear();
            setError(null);
          }}
          style={styles.toolbarAction}>
          {/* D2-11: `muted`, never the action hue — the thing that erases a
              signature must not wear the same colour as the thing to tap. */}
          <Text
            maxFontSizeMultiplier={1.6}
            style={[mobileTypography.label, { color: palette.muted }]}>
            Clear
          </Text>
        </FieldPressable>
      </View>

      {error ? <FieldAlert detail={error} title="Can't save that" tone="danger" /> : null}

      <View style={[styles.pad, { borderColor: palette.line }]}>
        <SignaturePad
          accessibilityLabel="Driver signature drawing area"
          onInkChange={setInked}
          ref={padRef}
          requiredMessage="Draw your signature before continuing."
          style={StyleSheet.absoluteFill}
        />
        {/* Sibling, never a child of the pad: `captureRef` photographs the pad,
            and a baseline drawn inside it would be inked into the PNG. */}
        <View pointerEvents="none" style={styles.guides}>
          <View style={[styles.baseline, { backgroundColor: palette.line }]} />
        </View>
      </View>

      <Text
        maxFontSizeMultiplier={1.6}
        style={[mobileTypography.meta, styles.hint, { color: palette.muted }]}>
        {inked ? 'Tap done to save this signature.' : 'Sign with your finger.'}
      </Text>

      <FieldAction
        disabled={!inked || saving || !ready}
        haptic="confirmation"
        label={saving ? 'Saving signature and location…' : 'Done'}
        onPress={() => void done()}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingHorizontal: mobileLayout.screenGutter,
    paddingBottom: mobileLayout.screenGutter,
    gap: 10,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: mobileLayout.minimumTouchTarget,
  },
  toolbarAction: {
    minHeight: mobileLayout.minimumTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  toolbarTitle: { flexShrink: 1, textAlign: 'center', paddingHorizontal: 8 },
  pad: {
    flex: 1,
    // The floor from the spec: a rotation-locked device, or an iPad split view
    // that ignores the landscape request, must still get a usable surface.
    minHeight: 200,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    overflow: 'hidden',
  },
  guides: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: 28,
  },
  baseline: { height: StyleSheet.hairlineWidth, width: '76%' },
  hint: { textAlign: 'center' },
});
