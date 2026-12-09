import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { ComponentProps, ReactNode } from 'react';
import { SymbolView } from '@/components/symbol-view';
import { formatMoney } from '@/domain/format';
import type { Cents } from '@/domain/types';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  mobileLayout,
  mobileMotion,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from './foundation';
import { triggerFieldHaptic, type FieldHaptic } from './interaction';

/**
 * The shared press mechanic: a real colour shift (`pressedColor`) plus a
 * subtle scale-down, instead of an opacity fade. Opacity fades wash out
 * whatever sits under the fill and read as "disabled," not "pressed" — a
 * colour shift stays legible and reads as depth. When no `pressedColor` is
 * given (e.g. a transparent-background row), it falls back to
 * `mobileMotion.pressedOpacity` so bare rows still get SOME press feedback.
 */
export function FieldPressable({
  pressedColor,
  restColor,
  style,
  ...props
}: {
  pressedColor?: string;
  restColor?: string;
} & ComponentProps<typeof Pressable>) {
  return (
    <Pressable
      {...props}
      style={(state) => [
        restColor ? { backgroundColor: restColor } : null,
        state.pressed
          ? {
              backgroundColor: pressedColor ?? restColor,
              opacity: pressedColor ? 1 : mobileMotion.pressedOpacity,
              transform: [{ scale: mobileMotion.pressedScale }],
            }
          : null,
        typeof style === 'function' ? style(state) : style,
      ]}
    />
  );
}

export function ScreenIdentityHeader({
  accessibilityLayout,
  alignTop = false,
  badgeAccessibilityLabel,
  badgeLabel,
  badgeTone = 'success',
  eyebrow,
  subtitle,
  title,
}: {
  accessibilityLayout: boolean;
  alignTop?: boolean;
  badgeAccessibilityLabel?: string;
  // Optional (widened 2026-09-08, composition rebuild): a role/identity word
  // ("Owner") is not a status and the header must be able to render with NO
  // trailing badge at all — only a call site with a REAL status (driver
  // availability, a live count) passes one. Every existing caller that
  // already passed a label keeps rendering byte-identical.
  badgeLabel?: string;
  // 'neutral' added 2026-08-17 (color-contract phase 1 fix round, P2-2): a
  // role/identity label (e.g. "Owner") is not a status — green is rationed
  // to terminal-good. Call sites that show a genuine status (availability,
  // a passed/failed check) keep 'success' or 'action'; identity-only badges
  // opt into 'neutral'.
  badgeTone?: 'success' | 'action' | 'neutral';
  eyebrow: string;
  subtitle?: string;
  title: string;
}) {
  const palette = useMobilePalette();
  // FIXED (slop wave A11): the trailing slot drew a filled `surface` pill with
  // a hairline border, which reads as a chip you can tap and gave a role word
  // ("Owner") the visual weight of a control (`owner__more__light.png`). Spec
  // §1 says this slot is a StatusIndicator dot + word — so the three
  // legitimate uses (driver availability, "Done", "Action needed") read as
  // status, and an identity badge has nowhere to hide. `action` maps onto the
  // indicator's `info` family: same blue signal, matched ink.
  const badgeStatusTone =
    badgeTone === 'success' ? 'success' : badgeTone === 'action' ? 'info' : 'neutral';

  return (
    <View
      style={[
        styles.identityHeader,
        alignTop && styles.identityHeaderTop,
        accessibilityLayout && styles.identityHeaderAccessibility,
      ]}>
      <View style={styles.identityCopy}>
        <View collapsable={false} style={styles.eyebrowSlot}>
          <Text
            maxFontSizeMultiplier={1.5}
            // The eyebrow names the organization. It is a quiet secondary
            // label, never a status, so it must not borrow a feedback colour.
            style={[mobileTypography.overline, { color: palette.muted }]}>
            {eyebrow}
          </Text>
        </View>
        <Text
          // FIXED (M-47, composition rebuild): the display role's law is 1.4,
          // matched below in `foundation.ts`'s own scale comment. 1.65 let
          // "Dispatch" break into "Dis / pat / ch" at accessibility-XXXL
          // because the title kept growing past the point this header's
          // fixed-row layout could still hold it on one line.
          maxFontSizeMultiplier={1.4}
          style={[mobileTypography.screenTitle, { color: palette.ink }]}>
          {title}
        </Text>
        {subtitle ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.identitySubtitle, { color: palette.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {badgeLabel ? (
        <View
          // `accessible` only when there is an override to announce: a View
          // that is not `accessible` ignores its own label on iOS, so without
          // this the caller's "Current role Owner" was silently dropped and
          // the indicator's own "Status Owner" was read instead.
          accessible={badgeAccessibilityLabel ? true : undefined}
          accessibilityLabel={badgeAccessibilityLabel}
          style={styles.identityBadge}>
          <StatusIndicator label={badgeLabel} tone={badgeStatusTone} />
        </View>
      ) : null}
    </View>
  );
}

export function FieldAlert({
  detail,
  title,
  tone = 'warning',
}: {
  detail: string;
  title: string;
  tone?: 'info' | 'warning' | 'danger';
}) {
  const palette = useMobilePalette();
  const signal =
    tone === 'danger'
      ? { fill: palette.dangerSoft, ink: palette.danger }
      : tone === 'info'
        ? { fill: palette.infoSoft, ink: palette.info }
        : { fill: palette.warningSoft, ink: palette.warning };
  const icon = tone === 'info' ? 'info.circle.fill' : 'wifi.exclamationmark';

  return (
    <View
      accessibilityRole="alert"
      style={[
        styles.alert,
        { backgroundColor: signal.fill, borderColor: signal.ink },
      ]}>
      <SymbolView name={icon} tintColor={signal.ink} size={20} />
      <View style={styles.alertCopy}>
        <Text style={[styles.alertTitle, { color: palette.ink }]}>{title}</Text>
        <Text style={[styles.alertBody, { color: palette.muted }]}>{detail}</Text>
      </View>
    </View>
  );
}

export function FieldAction({
  disabled = false,
  haptic,
  label,
  onPress,
  tone = 'primary',
}: {
  disabled?: boolean;
  haptic?: FieldHaptic;
  label: string;
  onPress?: () => void;
  tone?: 'primary' | 'secondary' | 'destructive' | 'instrument';
}) {
  const palette = useMobilePalette();
  const signal =
    tone === 'destructive'
      ? {
          background: palette.danger,
          border: palette.danger,
          ink: palette.instrumentInk,
        }
      : tone === 'secondary'
        ? {
            background: palette.surface,
            border: palette.line,
            ink: palette.ink,
          }
        : tone === 'instrument'
          ? {
              // Drawn on a Midnight instrument chassis, so it takes Bright Cyan
              // in BOTH schemes. `primary` would put Operational Cyan — the
              // light-SURFACE action — on a dark card (handoff §6.1).
              background: palette.instrumentAction,
              border: palette.instrumentAction,
              ink: palette.onInstrumentAction,
            }
          : {
            // Kinetic Capacity: Operational Cyan is the primary action on the
            // light operational canvas; Bright Cyan is reserved for the
            // Midnight instrument/camera chassis.
            background: palette.action,
            border: palette.action,
            ink: palette.onAction,
          };
  // Only the primary tone has a defined pressed variant in the palette; the
  // other tones fall back to `FieldPressable`'s opacity dim.
  const pressedBackground = tone === 'primary' ? palette.actionPressed : undefined;

  // Disabled state: real derived "off" tones (surfaceMuted fill, matching
  // quiet border, faint label) instead of an opacity fade. A faded FILL
  // still reads as "this is a button, dimmed" — a fade over `instrument`'s
  // saturated background is what it should be, but faded solid-colour tones
  // for primary/secondary/destructive read as a rendering glitch, not
  // "disabled". `instrument` sits on the Midnight chassis, where
  // `surfaceMuted` (a light-neutral ladder step) is the wrong hue entirely,
  // so it alone keeps the opacity dim.
  const disabledMuted = disabled && tone !== 'instrument';
  const background = disabledMuted ? palette.surfaceMuted : signal.background;
  const border = disabledMuted ? palette.surfaceMuted : signal.border;
  const ink = disabledMuted ? palette.faint : signal.ink;

  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        if (haptic) void triggerFieldHaptic(haptic);
        onPress?.();
      }}
      pressedColor={pressedBackground}
      restColor={background}
      style={[
        styles.action,
        { borderColor: border },
        disabled && tone === 'instrument' && { opacity: 0.46 },
      ]}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.actionText, { color: ink }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

/**
 * A section's title with one optional muted detail on its right.
 *
 * The detail is a SECONDARY label sharing a row with a title that always wins
 * the space it needs, so it has exactly two jobs: shrink, and stop. Before
 * A2 it did neither — no `flexShrink`, no line cap — so at the DEFAULT text
 * size it ran straight off the screen edge and was clipped mid-word:
 * "Check each exception, or confirm this wh" (`driver__pti-start__light.png`),
 * "Changes the role this build sh" (`owner__more__light.png`, and again at
 * XXXL). A detail longer than `SECTION_DETAIL_ROW_BUDGET` characters cannot
 * win a side-by-side row on any phone, so it stacks under the title instead
 * and takes the full width — the same shape `accessibilityLayout` already
 * used at large text sizes.
 */
export const SECTION_DETAIL_ROW_BUDGET = 28;

export function SectionHeader({
  accessibilityLayout,
  detail,
  title,
}: {
  accessibilityLayout: boolean;
  detail?: string;
  title: string;
}) {
  const palette = useMobilePalette();
  const stacked =
    accessibilityLayout || (detail ?? '').trim().length > SECTION_DETAIL_ROW_BUDGET;

  return (
    <View style={[styles.sectionHeader, stacked && styles.sectionHeaderAccessibility]}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.sectionTitle, { color: palette.ink }]}>
        {title}
      </Text>
      {detail ? (
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={2}
          style={[styles.sectionMeta, { color: palette.muted }]}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

export function InstrumentLabel({
  children,
  style,
  tone = 'instrument',
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  tone?: 'instrument' | 'route';
}) {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const ink =
    tone === 'route' ? palette.routeInstrumentMuted : palette.instrumentMuted;
  // FIXED 2026-08-17 (color-contract phase 1 fix round, P3): this label is
  // always drawn on a Midnight/instrument-family card, never the light
  // canvas — it was using `palette.action` (the light-surface Operational
  // Cyan #2952F5) regardless, which measured 2.91:1 on the dark card
  // (#111D32), the dimmest mark on it. LIGHT SCHEME ONLY: the dark scheme
  // already resolved `action` to the on-dark tint #6E8CFB (5.46:1), so only
  // the light-scheme render was under the 3:1 UI floor. The Open button
  // beside it already uses the on-dark tint (handoff §6.1); the signal now
  // matches it. Both pairs are measured by contrast-gate.test.ts as of this
  // round — the earlier "2.16:1" in this comment reproduced against no token
  // on the tree.
  const signal =
    tone === 'route' ? palette.routeInstrumentAction : palette.instrumentAction;
  // The signal bar is a fixed 18pt sibling in a single row, so at large text
  // the overline is the only thing that can give — it shrank and truncated
  // ("ACTIVE SESSION" read "ACTIVE SE" at accessibility XXXL). Stacking hands
  // the label the full width instead of asking it to compete for it.
  const stacked = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;

  return (
    <View
      style={[styles.instrumentLabel, stacked && styles.instrumentLabelStacked, style]}>
      <View style={[styles.instrumentSignal, { backgroundColor: signal }]} />
      <Text
        maxFontSizeMultiplier={1.7}
        style={[styles.instrumentOverline, { color: ink }]}>
        {children}
      </Text>
    </View>
  );
}

export function StatusIndicator({
  // ADJUDICATED 2026-08-17 (color-contract phase 1): the dot — a tiny fill +
  // muted text — is the default status idiom now, matching the reference
  // grammar (SuperDispatch/Ship.Cars: dense ink rows, status as tiny dots,
  // ONE compact filled tag reserved for genuine exceptions). `pill` still
  // exists for call sites that opt into the SuperDispatch INOP idiom for a
  // real exception (danger/warning), it just is not the default anymore.
  appearance = 'dot',
  label,
  tone = 'neutral',
}: {
  appearance?: 'dot' | 'pill';
  label: string;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
}) {
  const palette = useMobilePalette();
  const signal = {
    neutral: { fill: palette.surfaceMuted, ink: palette.muted },
    info: { fill: palette.infoSoft, ink: palette.infoInk },
    success: { fill: palette.successSoft, ink: palette.successInk },
    warning: { fill: palette.warningSoft, ink: palette.warningInk },
    danger: { fill: palette.dangerSoft, ink: palette.dangerInk },
  }[tone];

  return (
    <View
      accessibilityLabel={`Status ${label}`}
      style={[
        appearance === 'dot' ? styles.statusDotRow : styles.status,
        appearance === 'pill' && { backgroundColor: signal.fill },
      ]}>
      {appearance === 'dot' ? (
        <View style={[styles.statusDot, { backgroundColor: signal.ink }]} />
      ) : null}
      <Text
        maxFontSizeMultiplier={1.6}
        numberOfLines={1}
        style={[styles.statusText, { color: signal.ink }]}>
        {label}
      </Text>
    </View>
  );
}

export function MoneyDisplay({
  label,
  value,
}: {
  label: string;
  value: Cents | null;
}) {
  const palette = useMobilePalette();

  return (
    <View style={styles.money}>
      <Text
        adjustsFontSizeToFit
        minimumFontScale={0.72}
        numberOfLines={1}
        style={[mobileTypography.numeric, { color: palette.ink }]}>
        {formatMoney(value)}
      </Text>
      <Text style={[styles.moneyLabel, { color: palette.muted }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  identityHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  identityHeaderTop: { alignItems: 'flex-start' },
  identityHeaderAccessibility: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  identityCopy: { flex: 1, minWidth: 0, gap: 3 },
  eyebrowSlot: { minHeight: 15, justifyContent: 'center' },
  identitySubtitle: { flexShrink: 1, ...mobileTypography.label },
  // No fill, no border, no radius: the badge slot is now just the space the
  // dot-and-word occupies (A11). It keeps the touch-target minimum height so
  // the header row's rhythm does not change.
  identityBadge: { minHeight: mobileLayout.minimumTouchTarget, justifyContent: 'center' },
  alert: {
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    padding: 14,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
  },
  alertCopy: { flex: 1, gap: 2 },
  alertTitle: { fontSize: 14, fontWeight: '800' },
  alertBody: { fontSize: 12 },
  action: {
    minHeight: mobileLayout.primaryControlHeight,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: { fontSize: 14, fontWeight: '800' },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  sectionHeaderAccessibility: {
    alignItems: 'flex-start',
    flexDirection: 'column',
    gap: 3,
  },
  sectionTitle: { flexShrink: 1, ...mobileTypography.sectionTitle },
  // `flexShrink: 1` is the whole fix for the clipped detail (A2): without it
  // a secondary Text in a row layout is laid out at its intrinsic width and
  // simply overflows the screen.
  sectionMeta: {
    flexShrink: 1,
    ...mobileTypography.label,
    fontVariant: ['tabular-nums'],
  },
  instrumentLabel: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  instrumentLabelStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
  },
  instrumentSignal: { width: 18, height: 3, borderRadius: 2 },
  instrumentOverline: { flexShrink: 1, fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  status: {
    alignSelf: 'flex-start',
    borderRadius: mobileRadius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  statusDotRow: {
    minHeight: 24,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusDot: { width: 7, height: 7, borderRadius: mobileRadius.pill },
  // FIXED (slop wave A3): this was an ad-hoc uppercase micro-role — 10/800,
  // letter-spaced, `textTransform: 'uppercase'` — which turned every status
  // into AT RISK / IN TRANSIT / PENDING / DELIVERED stacks
  // (`accountant__today__light.png`). `foundation.ts` gives `overline` the
  // sole licence to shout, and spec §4 allows one overline per screen (the
  // eyebrow). A status is meta text; the DOT beside it is the signal.
  statusText: { flexShrink: 1, ...mobileTypography.meta },
  money: { minWidth: 0, gap: 4 },
  // Same law, same fix (A3): a caption under a number is micro meta text, not
  // a second overline competing with the screen's eyebrow.
  moneyLabel: { ...mobileTypography.micro },
});
