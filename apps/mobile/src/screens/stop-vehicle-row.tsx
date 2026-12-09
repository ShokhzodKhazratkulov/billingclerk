import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  StatusIndicator,
  useMobilePalette,
} from '@/design';
import {
  STOP_WORKSPACE_COPY,
  type StopVehicleRow as StopVehicleRowModel,
} from './stop-workspace-contract';

/**
 * One car on the Stop Workspace manifest.
 *
 * Lifted out of `stop-workspace-screen.tsx` at the 600-line ceiling, unchanged
 * apart from the coverage line. It DECIDES nothing — every string, tone and
 * count on it is already resolved by `stop-workspace-contract.ts`, which is the
 * module the node suite asserts; this file only draws them. The screen's guard
 * suite reads this file too, for the reason that guard already states: a rule
 * pinned against a screen goes quietly green over code that has merely moved
 * one file over.
 */
export function StopVehicleRowView({
  onPress,
  row,
}: {
  onPress: () => void;
  row: StopVehicleRowModel;
}) {
  const palette = useMobilePalette();
  // A real exception keeps the compact filled tag (spec §0: a badge only when
  // it names one). Every ordinary state — confirmed, not sent, not inspected,
  // released — is the DOT plus a muted word: "NOT INSPECTED" shouted the
  // least surprising fact on the screen, and it shouted because
  // `StatusIndicator`'s label style was an ad-hoc uppercase micro-role. That
  // role is meta text since slop-wave A3, so the word arrives sentence-cased
  // from the contract and the dot carries the signal (spec §9, D1-3).
  const isException = row.tone === 'danger' || row.tone === 'warning';
  const body = (
    <View style={styles.rowBody}>
      <View style={styles.rowText}>
        {/* The CAR leads: "2024 BMW X5 · Alpine White". The identifier is meta
            beneath it — see `vehicleTitle` in the contract. */}
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.rowTitle, { color: palette.ink }]}>
          {row.title}
        </Text>
        <StatusIndicator
          appearance={isException ? 'pill' : 'dot'}
          label={row.stateLabel}
          tone={
            row.tone === 'danger'
              ? 'danger'
              : row.tone === 'warning'
                ? 'warning'
                : row.tone === 'clean'
                  ? 'success'
                  // `awaiting` with no real problem is the ordinary, quiet
                  // case — "hasn't been inspected yet" is not itself an
                  // exception, so it takes the muted dot rather than the
                  // info-blue one `onDevice`/`waived` keep (M-33).
                  : row.state === 'awaiting'
                    ? 'neutral'
                    : 'info'
          }
        />
        {row.vinLine ? (
          <Text
            accessibilityLabel={row.vinAccessibilityLabel ?? undefined}
            maxFontSizeMultiplier={1.8}
            style={[styles.rowSubtitle, { color: palette.muted }]}>
            {row.vinLine}
          </Text>
        ) : null}
        {row.detail ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.rowSubtitle, { color: palette.muted }]}>
            {row.detail}
          </Text>
        ) : null}
        {/* The evidence this phone is holding, visible WITHOUT opening
            anything. On a physical iPhone the photos were saving correctly and
            the driver had no surface that showed them; a manifest that says
            nothing about coverage is how "my photos are gone" gets reported for
            evidence that is sitting right there. */}
        {row.photoLabel ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.rowSubtitle, { color: palette.muted }]}>
            {row.photoLabel}
          </Text>
        ) : null}
        {row.markCount > 0 ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.rowSubtitle, { color: palette.muted }]}>
            {STOP_WORKSPACE_COPY.marks(row.markCount)}
          </Text>
        ) : null}
      </View>
    </View>
  );

  if (!row.actionable) {
    return (
      <View
        style={[
          styles.row,
          { backgroundColor: palette.surface, borderColor: palette.line },
        ]}>
        {body}
      </View>
    );
  }

  return (
    <Pressable
      // The coverage reaches VoiceOver too. A screen-reader driver who cannot
      // see the third line under the title would otherwise have no way to know
      // this car already holds evidence before deciding to tap it.
      accessibilityLabel={[
        row.title,
        row.stateLabel,
        // The spaced-digit form, so VoiceOver reads the fragment out rather
        // than saying "vin ellipsis rten thousand four hundred eighty-two".
        row.vinAccessibilityLabel,
        row.photoLabel,
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityRole="button"
      onPress={onPress}
      style={[
        styles.row,
        { backgroundColor: palette.surface, borderColor: palette.line },
      ]}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    borderWidth: 1,
    borderRadius: mobileRadius.card,
    paddingHorizontal: mobileSpacing[3],
    paddingVertical: mobileSpacing[3],
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: mobileSpacing[3],
  },
  rowText: {
    flex: 1,
    gap: mobileSpacing[1],
  },
  rowTitle: {
    ...mobileTypography.body,
  },
  rowSubtitle: {
    ...mobileTypography.meta,
  },
});
