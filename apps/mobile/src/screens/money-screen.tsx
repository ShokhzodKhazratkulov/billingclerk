import { StyleSheet, useWindowDimensions } from 'react-native';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldScreen,
  ScreenIdentityHeader,
  mobileLayout,
} from '@/design';
import { EmptyState } from '@/design/empty-state';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { moneyAccessForRole } from '@/navigation/role-navigation';
import { useApp } from '@/providers/app-provider';
import { DriverEarningsScreen } from './driver-earnings-screen';
import { OfficeMoneyScreen } from './office-money-screen';

/**
 * Money routes by role: a driver sees their own settlement, a finance role sees
 * the org receivables, and everyone else sees an honest "no access" state
 * rather than a softer read-only view of money they are not entitled to.
 *
 * `moneyAccessForRole` is the SAME rule that decides whether the tab is shown
 * at all (`nativeTabsForRole`), so the branch below is defensive rather than a
 * live path — a role with `access === null` never reaches a visible Money tab.
 */
export function MoneyScreen() {
  const { profile } = useApp();
  const access = moneyAccessForRole(profile.role);

  if (access === 'driver') return <DriverEarningsScreen />;
  if (access === 'office') return <OfficeMoneyScreen />;

  return <NoMoneyAccessScreen />;
}

function NoMoneyAccessScreen() {
  const { profile } = useApp();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        eyebrow={profile.organizationName}
        title={ROLE_TAB_LABELS[profile.role].money}
      />
      <EmptyState
        detail="Ask an owner or accountant for access to receivables and payments."
        title="No finance access"
      />
    </FieldScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
  },
});
