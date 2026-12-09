import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { StopCloseoutScreen } from '@/screens/stop-closeout-screen';

export default function StopCloseoutRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <StopCloseoutScreen />
    </>
  );
}
