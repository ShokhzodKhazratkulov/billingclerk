import { ActivityIndicator, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { CAPTURE_STEPS, type CaptureStep } from '@billingclerk/core/capture-flow';
import { containerFor, FieldPressable, StatusIndicator } from '@/design';
import type { InspectionPhase } from '@/inspection/repository';
import type { InspectionFooterStatus } from './inspection-screen-contract';
import {
  inspectionStyles as styles,
  type InspectionPalette,
} from './inspection-screen.styles';

export function InspectionGate({
  error,
  onBack,
  palette,
}: {
  error: string | null;
  onBack: () => void;
  palette: InspectionPalette;
}) {
  const errorSignal = containerFor(palette, 'warning');
  return (
    <View style={[styles.loading, { backgroundColor: palette.canvas }]}>
      {error ? (
        <>
          <View style={[styles.gateMark, { backgroundColor: errorSignal.fill }]}>
            <SymbolView name="exclamationmark.triangle.fill" tintColor={errorSignal.glyph} size={28} />
          </View>
          <Text maxFontSizeMultiplier={1.8} style={[styles.gateTitle, { color: palette.ink }]}>
            Inspection unavailable
          </Text>
          <Text maxFontSizeMultiplier={2} style={[styles.gateBody, { color: palette.muted }]}>
            {error}
          </Text>
          <FieldPressable
            accessibilityRole="button"
            onPress={onBack}
            restColor={palette.surfaceMuted}
            style={styles.secondary}>
            <Text maxFontSizeMultiplier={1.8} style={[styles.secondaryText, { color: palette.ink }]}>
              Back to load
            </Text>
          </FieldPressable>
        </>
      ) : (
        <ActivityIndicator color={palette.action} />
      )}
    </View>
  );
}

/**
 * The wizard's one footer.
 *
 * D2-10: it used to draw THREE geometries across three steps — a full-width
 * single button on Photos (no Back), Back + primary on Review and Sign, and a
 * left-floating status word with a right-offset primary once signed. One
 * geometry now: `Back` on the left, the primary on the right, and a single
 * status line above the bar.
 *
 * D2-7: the primary is `disabled` when the step's requirements are unmet, with
 * the blocking reason in one muted line — the stop-workspace pattern
 * (COMPOSITION_SPEC §5). It used to be full-strength blue at 0 of 8 photos,
 * under a live amber blocker, and over an empty name with an empty signature
 * pad; the refusal arrived afterwards as a thrown message, or not at all.
 */
export function InspectionFooter({
  accessibilityLayout,
  blockedReason,
  embedded = false,
  onBack,
  palette,
  phase,
  ready,
  signed,
  status,
  step,
  working,
  onStep,
  onFinish,
}: {
  accessibilityLayout: boolean;
  /** Why the primary is disabled, in the driver's words, or null. */
  blockedReason: string | null;
  embedded?: boolean;
  /** Leaves the inspection entirely — the SAME destination the native
   *  header's Close button uses. Wired to the primary once the vehicle is
   *  signed (M-31): there is nothing left on this screen to walk forward
   *  through. */
  onBack: () => void;
  palette: InspectionPalette;
  phase: InspectionPhase;
  /** `stepReadiness(step, …).ready`, plus `canFinish` on the sign step. */
  ready: boolean;
  /** `session.signedAt !== null` — Finish already succeeded for this
   *  vehicle. */
  signed: boolean;
  /** The ONE sync line this screen is allowed (D2-10). */
  status: InspectionFooterStatus;
  step: CaptureStep;
  working: boolean;
  onStep: (step: CaptureStep) => void;
  onFinish: () => void;
}) {
  const index = CAPTURE_STEPS.indexOf(step);
  const last = index === CAPTURE_STEPS.length - 1;
  const disabled = working || !ready;

  return (
    <View
      style={[
        styles.footer,
        embedded ? styles.footerEmbedded : styles.footerOverlay,
        accessibilityLayout && styles.footerAccessibility,
        { backgroundColor: palette.surface, borderTopColor: palette.line },
      ]}>
      {/* ONE line above the bar. The blocker wins it when there is one: a
          driver who cannot move forward needs the reason more than the sync
          state, and two stacked lines would push the bar past the scroll's
          bottom clearance. */}
      {!signed && disabled && blockedReason ? (
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={2}
          style={[styles.footerReason, { color: palette.muted }]}>
          {blockedReason}
        </Text>
      ) : (
        <View style={styles.footerStatus}>
          <StatusIndicator
            label={signed ? 'Signed' : status.label}
            tone={signed ? 'success' : status.tone}
          />
        </View>
      )}
      <View
        style={[
          styles.footerBar,
          accessibilityLayout && styles.footerBarAccessibility,
        ]}>
        <FieldPressable
          accessibilityLabel={
            signed || index === 0
              ? 'Close inspection'
              : `Back to ${CAPTURE_STEPS[index - 1]} step`
          }
          accessibilityRole="button"
          onPress={() =>
            signed || index === 0 ? onBack() : onStep(CAPTURE_STEPS[index - 1])
          }
          restColor={palette.surfaceMuted}
          style={[styles.secondary, accessibilityLayout && styles.secondaryAccessibility]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.secondaryText, { color: palette.ink }]}>
            {signed || index === 0 ? 'Close' : 'Back'}
          </Text>
        </FieldPressable>
        {/* M-31: the pre-fix screen left "Finish delivery" as the primary
            after Finish had already succeeded — a driver who tapped it again
            gained nothing and lost the fact that they were done. */}
        <FieldPressable
          accessibilityRole="button"
          accessibilityState={{ disabled: signed ? false : disabled }}
          disabled={signed ? false : disabled}
          onPress={() => {
            if (signed) onBack();
            else if (last) onFinish();
            else onStep(CAPTURE_STEPS[index + 1]);
          }}
          pressedColor={
            !signed && disabled ? undefined : palette.actionPressed
          }
          restColor={!signed && disabled ? palette.surfaceMuted : palette.action}
          style={[styles.primary, accessibilityLayout && styles.primaryAccessibility]}>
          {working ? (
            <ActivityIndicator color={palette.onAction} />
          ) : (
            <Text
              maxFontSizeMultiplier={1.8}
              style={[
                styles.primaryText,
                {
                  color:
                    !signed && disabled ? palette.faint : palette.onAction,
                },
              ]}>
              {signed
                ? 'Back to stop'
                : last
                  ? `Finish ${phase.toLowerCase()}`
                  : `Continue to ${CAPTURE_STEPS[index + 1]}`}
            </Text>
          )}
        </FieldPressable>
      </View>
    </View>
  );
}
