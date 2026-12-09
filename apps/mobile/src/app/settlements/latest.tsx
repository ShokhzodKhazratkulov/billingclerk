import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { SettlementDetailScreen } from '@/screens/settlement-detail-screen';

export default function LatestSettlementRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack
            ? undefined
            : () => <HeaderFallbackBackButton />,
        }}
      />
      <SettlementDetailScreen />
    </>
  );
}
