import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { PtiDefectsScreen } from '@/screens/pti-defects-screen';

export default function PtiDefectsRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <PtiDefectsScreen />
    </>
  );
}
