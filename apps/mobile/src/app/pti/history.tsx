import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { PtiHistoryScreen } from '@/screens/pti-history-screen';

export default function PtiHistoryRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Inspection history',
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <PtiHistoryScreen />
    </>
  );
}
