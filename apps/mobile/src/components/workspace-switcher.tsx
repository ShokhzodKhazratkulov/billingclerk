import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import {
  FieldPressable,
  SectionHeader,
  mobileRadius,
  mobileTypography,
  type MobilePalette,
} from '@/design';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { shouldShowSyncNotice } from './workspace-switch-notice';

export function WorkspaceSwitcher({
  accessibilityLayout,
  palette,
  unsentCount,
}: {
  accessibilityLayout: boolean;
  palette: MobilePalette;
  /** The live workspace-switch backlog total (`useWorkspaceSwitchUnsentCount`)
   *  — the same fact `assertWorkspaceSwitchSafe` refuses the switch on. */
  unsentCount: number | null;
}) {
  const {
    isDemo,
    organizations,
    organizationsLoading,
    organizationsUnavailable,
    profile,
    switchOrganization,
  } = useApp();
  const { runWorkspaceSwitch } = useOfflineSync();
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  if (isDemo || organizations.length < 2) return null;

  const change = async (orgId: string) => {
    if (switchingId || orgId === profile.organizationId) return;
    setSwitchingId(orgId);
    try {
      await runWorkspaceSwitch(() => switchOrganization(orgId));
    } catch (cause) {
      Alert.alert(
        'Workspace unchanged',
        cause instanceof Error ? cause.message : 'Try again.'
      );
    } finally {
      setSwitchingId(null);
    }
  };

  return (
    <View style={styles.section}>
      <SectionHeader
        accessibilityLayout={accessibilityLayout}
        detail={`${organizations.length} companies`}
        title="Companies"
      />
      <View style={[styles.list, { backgroundColor: palette.surface }]}>
        {organizations.map((organization, index) => {
          const selected = organization.id === profile.organizationId;
          const pending = organization.id === switchingId;
          return (
            <FieldPressable
              accessibilityRole="radio"
              accessibilityState={{
                selected,
                busy: pending,
                disabled: switchingId !== null,
              }}
              disabled={switchingId !== null}
              key={organization.id}
              onPress={() => void change(organization.id)}
              restColor={selected ? palette.selectedChip : palette.surface}
              style={[
                styles.row,
                index < organizations.length - 1 && {
                  borderBottomColor: palette.line,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                },
              ]}>
              <View style={styles.rowCopy}>
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.name, { color: selected ? palette.onSelectedChip : palette.ink }]}>
                  {organization.name}
                </Text>
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[styles.role, { color: selected ? palette.onSelectedChip : palette.muted }]}>
                  {organization.role}
                </Text>
              </View>
              <SymbolView
                name={pending ? 'arrow.triangle.2.circlepath' : selected ? 'checkmark.circle.fill' : 'circle'}
                tintColor={selected ? palette.onSelectedChip : palette.muted}
                size={20}
              />
            </FieldPressable>
          );
        })}
      </View>
      {organizationsLoading || organizationsUnavailable ? (
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={2}
          style={[styles.note, { color: palette.muted }]}>
          {organizationsUnavailable ? 'Could not refresh companies. Current access is unchanged.' : 'Refreshing company access…'}
        </Text>
      ) : shouldShowSyncNotice(unsentCount) ? (
        <Text maxFontSizeMultiplier={2} style={[styles.note, { color: palette.muted }]}>
          Finish syncing before switching.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  list: { borderRadius: mobileRadius.card, overflow: 'hidden' },
  row: { minHeight: 58, paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  rowCopy: { flex: 1, gap: 2 },
  name: { ...mobileTypography.bodyStrong },
  role: { ...mobileTypography.meta, textTransform: 'capitalize' },
  note: { ...mobileTypography.meta, paddingHorizontal: 2 },
});
