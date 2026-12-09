import { StyleSheet, Text, View } from 'react-native';
import { ActionRow } from './action-row';
import { mobileSpacing, mobileTypography, useMobilePalette } from './foundation';

export interface EmptyStateAction {
  label: string;
  onPress: () => void;
}

/**
 * The one way a screen says "there is nothing here yet" or "you can't see
 * this" (slop-fix wave, package B1-office).
 *
 * Three call sites (`money-screen.tsx`'s no-access card, `office-money-
 * screen.tsx`'s demo state, `team-screen.tsx`'s empty roster) each grew their
 * own lone-`<Text>` variant — a developer sentence sitting alone on an
 * otherwise blank screen, one of them literally reading "Demo has no
 * ledger." No illustration, no icon tile, no headline-with-exclamation: flat
 * text under the header, using the same type roles every other screen uses
 * (`rowTitle` / `meta`), plus at most one `ActionRow` when there is a real
 * action to offer.
 */
export function EmptyState({
  action,
  detail,
  title,
}: {
  action?: EmptyStateAction;
  detail?: string;
  title: string;
}) {
  const palette = useMobilePalette();
  return (
    <View style={styles.container}>
      <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.rowTitle, { color: palette.ink }]}>
        {title}
      </Text>
      {detail ? (
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: palette.muted }]}>
          {detail}
        </Text>
      ) : null}
      {action ? (
        <View style={styles.action}>
          <ActionRow isLast onPress={action.onPress} title={action.label} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: mobileSpacing[2] },
  action: { marginTop: mobileSpacing[1] },
});
