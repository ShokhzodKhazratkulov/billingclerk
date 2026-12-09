import { router } from 'expo-router';
import { SymbolView } from '@/components/symbol-view';
import { Pressable, StyleSheet } from 'react-native';
import { mobileRoutes } from '@/navigation/routes';
import { loadListRouteForRole } from '@/navigation/role-navigation';
import { useApp } from '@/providers/app-provider';
import { mobileLayout, useMobilePalette } from '@/design';

const TAB_LABEL = {
  loads: 'Loads',
  operations: 'Operations',
  today: 'Today',
} as const;

/**
 * The way out when there is no back stack — a cold start from a deep link or a
 * push notification.
 *
 * The destination follows the ROLE. `mobileRoutes.loads` is not a visible tab
 * for an accountant or a readonly viewer, so the one escape hatch from a
 * deep-linked load used to replace them onto a tab that is not there. The
 * ACCESSIBILITY label still follows the destination for the same reason: a
 * control that announces "Loads" and lands on Today is lying about where it
 * goes.
 *
 * Slop wave A9: the visible label is gone and the chevron takes `ink`, so
 * this fallback is indistinguishable from the native back chevron beside it
 * (spec §1: a pushed screen keeps the native header with a minimal back
 * chevron and no back label). It draws no disc and no shadow — shadows are
 * rationed to floating elements (`foundation.ts`), and a header is opaque.
 * NOTE: the clipped square shadow the smoke run caught on
 * `driver__stop-screen__light.png` / `driver__inspection-start__light.png` is
 * NOT this component — those screens had a back stack, so iOS 26's own glass
 * back button was drawn. See the package report.
 */
export function HeaderFallbackBackButton() {
  const colors = useMobilePalette();
  const { profile } = useApp();
  const target = loadListRouteForRole(profile.role);
  const label = TAB_LABEL[target];

  return (
    <Pressable
      accessibilityLabel={`Back to ${label}`}
      accessibilityRole="button"
      hitSlop={8}
      onPress={() => router.replace(mobileRoutes[target])}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <SymbolView name="chevron.left" size={19} tintColor={colors.ink} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    minHeight: mobileLayout.minimumTouchTarget,
    minWidth: mobileLayout.minimumTouchTarget,
    paddingRight: 8,
  },
  pressed: {
    opacity: 0.45,
  },
});
