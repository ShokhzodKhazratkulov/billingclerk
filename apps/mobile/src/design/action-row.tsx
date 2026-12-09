import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { FieldPressable } from './mobile-components';
import { mobileLayout, mobileSpacing, mobileTypography, useMobilePalette } from './foundation';

/** A detail line is never clamped below this — see `detailLines` below. */
export const DETAIL_MINIMUM_LINES = 3;

/** At this text scale and above, the detail gets a fourth line. */
export const DETAIL_LINE_GROWTH_SCALE = 1.2;

/**
 * THE secondary action: a flat row on the canvas with a chevron.
 *
 * Every screen used to invent its own — a card slab, a tinted tile with an
 * icon, a second full-width button. One primary per screen is the law; this is
 * what everything that is not the primary becomes. Hairline separator, no card
 * chrome, no icon-in-square. `destructive` is for sign-out and its kin only.
 */
export function ActionRow({
  accessibilityLabel,
  detail,
  disabled = false,
  exceptionWord,
  isLast = false,
  onPress,
  title,
  tone = 'default',
  trailing = 'chevron',
}: {
  accessibilityLabel?: string;
  detail?: string;
  /** A busy or inert row dims AND announces disabled — never a live-looking dead tap. */
  disabled?: boolean;
  /**
   * ONE exception word in amber, appended after `detail` (composition
   * rebuild, spec §2/§9) — e.g. "Pre-trip inspection · 12 checks" with "Due
   * now" in amber. Never a second colour on the row otherwise; omit or pass
   * null when there is nothing real to flag.
   */
  exceptionWord?: string | null;
  isLast?: boolean;
  onPress: () => void;
  title: string;
  tone?: 'default' | 'destructive';
  trailing?: 'chevron' | 'none';
}) {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const ink = tone === 'destructive' ? palette.dangerInk : palette.ink;
  // FIXED (slop wave A8): the detail was clamped at two lines, which ate the
  // MIDDLE of a three-line instruction at XXXL — "Check each exception, [or
  // confirm this whole] section is clear." on
  // `driver__pti-checklist__light__xxxl.png`. A row may grow; an instruction
  // may not lose its verb. Three lines is the floor, four once the user has
  // asked for larger text.
  const detailLines = fontScale >= DETAIL_LINE_GROWTH_SCALE ? 4 : DETAIL_MINIMUM_LINES;
  const defaultLabel = [title, detail, exceptionWord].filter(Boolean).join('. ');
  return (
    <FieldPressable
      accessibilityLabel={accessibilityLabel ?? defaultLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      pressedColor={palette.surfaceMuted}
      style={[
        styles.row,
        disabled && styles.rowDisabled,
        !isLast && { borderBottomColor: palette.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.copy}>
        <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: ink }]}>
          {title}
        </Text>
        {detail || exceptionWord ? (
          <Text
            maxFontSizeMultiplier={1.8}
            numberOfLines={detailLines}
            style={styles.detail}>
            {detail ? <Text style={{ color: palette.muted }}>{detail}</Text> : null}
            {detail && exceptionWord ? <Text style={{ color: palette.muted }}> · </Text> : null}
            {exceptionWord ? <Text style={{ color: palette.warning }}>{exceptionWord}</Text> : null}
          </Text>
        ) : null}
      </View>
      {trailing === 'chevron' ? (
        <SymbolView name="chevron.right" tintColor={palette.faint} size={15} />
      ) : null}
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: mobileLayout.minimumTouchTarget + mobileSpacing[4],
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
    paddingVertical: mobileSpacing[3],
  },
  rowDisabled: { opacity: 0.46 },
  copy: { flex: 1, minWidth: 0, gap: mobileSpacing[1] },
  title: { flexShrink: 1, ...mobileTypography.rowTitle },
  detail: { flexShrink: 1, ...mobileTypography.meta },
});
