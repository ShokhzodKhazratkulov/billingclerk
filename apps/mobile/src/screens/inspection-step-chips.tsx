import { ScrollView, Text, View } from 'react-native';
import { CAPTURE_STEPS, type CaptureStep } from '@billingclerk/core/capture-flow';
import { FieldPressable } from '@/design';
import {
  inspectionStyles as styles,
  type InspectionPalette,
} from './inspection-screen.styles';

/**
 * The wizard's three step chips.
 *
 * Lifted out of `inspection-screen.tsx`, which sits at the repo's 600-line
 * ceiling (`scripts/check-loc.mjs`) — the same reason `finish-contract.ts` and
 * `inspection-step-content.tsx` live beside it.
 *
 * D2-6: a COMPLETED chip used to fill `successSoft` with a `success` ring and
 * a green numeral badge. Green is rationed to terminal good (COMPOSITION_SPEC
 * §4: Delivered / Paid / Synced) and "you walked past this step" is not that —
 * the wizard stamped two green trophies on a delivery whose evidence had not
 * left the phone, beside a red banner saying exactly that. Progress is
 * achromatic now: `surfaceMuted` fill, ink numeral circle, ink label. The one
 * green state on this screen is the synced/signed footer at the end.
 */
export function InspectionStepChips({
  onStep,
  palette,
  step,
}: {
  onStep: (step: CaptureStep) => void;
  palette: InspectionPalette;
  step: CaptureStep;
}) {
  return (
    <ScrollView
      contentContainerStyle={styles.steps}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.stepsScroll}>
      {CAPTURE_STEPS.map((value, index) => {
        const selected = value === step;
        const completed = CAPTURE_STEPS.indexOf(step) > index;
        return (
          <FieldPressable
            accessibilityLabel={`${value} step${completed ? ', done' : ''}`}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            key={value}
            onPress={() => onStep(value)}
            restColor={
              selected ? palette.instrumentDeep : palette.surfaceMuted
            }
            style={styles.step}>
            <View
              style={[
                styles.stepIndex,
                {
                  // Selected sits on the Midnight `instrumentDeep` fill, so
                  // the accent badge on it takes the instrument tone, not
                  // the light-canvas action colour.
                  backgroundColor: selected
                    ? palette.instrumentAction
                    : completed
                      ? palette.ink
                      : palette.canvas,
                },
              ]}>
              <Text
                maxFontSizeMultiplier={1.6}
                style={[
                  styles.stepNumber,
                  {
                    color: selected
                      ? palette.onInstrumentAction
                      : completed
                        ? palette.instrumentInk
                        : palette.muted,
                  },
                ]}>
                {completed ? '✓' : index + 1}
              </Text>
            </View>
            <Text
              maxFontSizeMultiplier={1.7}
              style={[
                styles.stepLabel,
                { color: selected ? palette.instrumentInk : palette.ink },
              ]}>
              {value}
            </Text>
          </FieldPressable>
        );
      })}
    </ScrollView>
  );
}
