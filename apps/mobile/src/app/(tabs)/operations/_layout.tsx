import { TabStack } from '@/components/tab-stack';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { useApp } from '@/providers/app-provider';

export default function OperationsLayout() {
  const { profile } = useApp();
  return (
    <TabStack
      headerShown={false}
      title={ROLE_TAB_LABELS[profile.role].operations}
    />
  );
}
