import { router, Stack, useLocalSearchParams } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { LoadFinanceScreen } from '@/screens/load-finance-screen';

export default function LoadFinanceRoute() {
  const { loadId } = useLocalSearchParams<{ loadId: string }>();
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Load finances',
          // A deep link with no history still needs a way out.
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <LoadFinanceScreen loadId={loadId} />
    </>
  );
}
