import { NativeTabs } from 'expo-router/unstable-native-tabs';
import { useMobilePalette } from '@/design';
import { nativeTabsForRole } from '@/navigation/role-navigation';
import { useApp } from '@/providers/app-provider';

export default function TabsLayout() {
  const colors = useMobilePalette();
  const { profile } = useApp();
  const tabs = nativeTabsForRole(profile.role);

  return (
    <NativeTabs
      key={profile.role}
      backBehavior="history"
      backgroundColor={colors.surface}
      indicatorColor={colors.actionSoft}
      iconColor={{ default: colors.muted, selected: colors.action }}
      labelStyle={{ default: { color: colors.muted }, selected: { color: colors.action } }}
      labelVisibilityMode="labeled"
      minimizeBehavior="never"
      tintColor={colors.action}>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.today.visible} name="today">
        <NativeTabs.Trigger.Label>{tabs.today.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'calendar', selected: 'calendar' }}
          md={{ default: 'calendar_today', selected: 'calendar_today' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.operations.visible} name="operations">
        <NativeTabs.Trigger.Label>{tabs.operations.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'rectangle.stack', selected: 'rectangle.stack' }}
          md={{ default: 'dashboard', selected: 'dashboard' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.loads.visible} name="loads">
        <NativeTabs.Trigger.Label>{tabs.loads.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'truck.box', selected: 'truck.box' }}
          md={{ default: 'local_shipping', selected: 'local_shipping' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.inbox.visible} name="inbox">
        <NativeTabs.Trigger.Label>{tabs.inbox.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'message', selected: 'message' }}
          md={{ default: 'mail', selected: 'mail' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.money.visible} name="money">
        <NativeTabs.Trigger.Label>{tabs.money.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'dollarsign.circle', selected: 'dollarsign.circle' }}
          md={{ default: 'attach_money', selected: 'attach_money' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.team.visible} name="team">
        <NativeTabs.Trigger.Label>{tabs.team.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'person.2', selected: 'person.2' }}
          md={{ default: 'groups', selected: 'groups' }}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger disableTransparentOnScrollEdge hidden={!tabs.more.visible} name="more">
        <NativeTabs.Trigger.Label>{tabs.more.label}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'ellipsis.circle', selected: 'ellipsis.circle' }}
          md={{ default: 'more_horiz', selected: 'more_horiz' }}
        />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
