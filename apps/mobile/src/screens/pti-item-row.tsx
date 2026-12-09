import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import {
  FieldPressable,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type { PtiAnswer, PtiTemplateItem } from '@/pti/pti-domain';
import { ptiRowState } from '@/pti/pti-zone-contract';
import { PtiItemArtwork, PtiStatusArtwork } from '@/design/pti/pti-artwork';
import { ptiAnswerMark } from '@/design/pti/pti-artwork-contract';

/**
 * ONE walk row.
 *
 * There is NO Pass control here any more, and that is the whole redesign: the
 * driver used to make 49 explicit decisions (Pass / Fail / N/A on every row),
 * which is the "very exhaustive" the owner felt. 49 CFR 396.11(a)(2)(i) is
 * exception-based — "Drivers are not required to prepare a report if no defect
 * or deficiency is discovered" — so the affirmative record is made once per
 * ZONE by the screen's single primary, and a row is only ever touched to
 * report something wrong.
 *
 * What is left is a flat list row (COMPOSITION_SPEC §2): label, one muted
 * `help` line, trailing chevron. Colour appears in exactly one case — the row
 * carries a defect — and then it names the severity rather than sounding a
 * generic alarm.
 */
export function PtiItemRow({
  accessibilityLayout,
  answer,
  isLast = false,
  item,
  onPress,
  photoCount,
}: {
  accessibilityLayout: boolean;
  answer: PtiAnswer | undefined;
  /** Suppresses the hairline separator on the last row of a zone. */
  isLast?: boolean;
  item: PtiTemplateItem;
  onPress: () => void;
  photoCount: number;
}) {
  const palette = useMobilePalette();
  const { width } = useWindowDimensions();
  const stacked = accessibilityLayout || width < 360;
  const state = ptiRowState(answer);
  const statusInk = state.tone === 'danger' ? palette.dangerInk : palette.muted;
  const accessibilityLabel = [item.label, item.help, state.statusWord ?? 'Not reported']
    .filter(Boolean)
    .join('. ');

  return (
    <FieldPressable
      accessibilityHint="Opens the defect sheet for this check"
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      pressedColor={palette.surfaceMuted}
      style={[
        styles.row,
        stacked && styles.rowAccessibility,
        !isLast && {
          borderBottomColor: palette.line,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}
      testID={`pti-row-${item.key}`}>
      <PtiItemArtwork itemKey={item.key} />
      <View style={styles.details}>
        <View style={styles.copy}>
          <Text maxFontSizeMultiplier={1.6} style={[styles.label, { color: palette.ink }]}>
            {item.label}
          </Text>
          {item.help ? (
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.help, { color: palette.muted }]}>
              {item.help}
            </Text>
          ) : null}
          {state.statusWord ? (
            <View style={styles.statusLine}>
              <PtiStatusArtwork mark={ptiAnswerMark(answer)} size={28} />
              <Text maxFontSizeMultiplier={1.8} style={[styles.status, { color: statusInk }]}>
                {state.statusWord}
                {state.hasDefect && photoCount > 0
                  ? ` · ${photoCount} photo${photoCount === 1 ? '' : 's'}`
                  : ''}
              </Text>
            </View>
          ) : null}
        </View>
        <SymbolView name="chevron.right" tintColor={palette.faint} size={15} />
      </View>
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  // ≥56pt (spec §2) — comfortably above the 44pt floor, because this row is
  // tapped standing beside a truck, not sitting at a desk.
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
    paddingVertical: mobileSpacing[3],
  },
  // At accessibility text sizes the chevron stops sharing a vertical centre
  // with a four-line help string.
  rowAccessibility: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    minHeight: mobileLayout.minimumTouchTarget,
  },
  details: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, alignSelf: 'stretch' },
  statusLine: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  label: { flexShrink: 1, ...mobileTypography.rowTitle },
  help: { flexShrink: 1, ...mobileTypography.meta },
  status: { flexShrink: 1, ...mobileTypography.label },
});
