import { TabStack } from '@/components/tab-stack';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { useApp } from '@/providers/app-provider';

export default function LoadsLayout() {
  const { profile } = useApp();
  // Same authority `nativeTabsForRole` reads for the tab bar's own label
  // (A15) — this file used to hardcode "Loads" while the tab said "Work" for
  // a driver, which is the one-authority-one-word defect this fixes.
  return (
    <TabStack headerShown={false} title={ROLE_TAB_LABELS[profile.role].loads} />
  );
}
