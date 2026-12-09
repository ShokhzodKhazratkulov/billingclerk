import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { StopWorkspaceScreen } from '@/screens/stop-workspace-screen';

export default function StopWorkspaceRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <StopWorkspaceScreen />
    </>
  );
}
