import { ActivityIndicator, View } from 'react-native';
import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router';
import type { Href } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { useMobilePalette } from '@/design';
import { LoadDetailScreen } from '@/screens/load-detail-screen';
import { stopRoute } from '@/navigation/routes';
import { shouldRedirectToStop } from '@/navigation/stop-redirect';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';

export default function LoadRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getLoad, isReady, profile } = useApp();
  const { loadIntents } = useOfflineSync();
  const colors = useMobilePalette();
  const load = getLoad(id);
  const canGoBack = router.canGoBack();

  // Decide ONCE. `getLoad` returns null both while the payload is loading and
  // when the load is genuinely out of scope, so acting on it before `isReady`
  // renders load detail — or worse, "Load unavailable" — and then yanks it out
  // from under a driver who has already reached for the screen.
  if (!isReady) {
    return (
      <View
        style={{
          alignItems: 'center',
          backgroundColor: colors.canvas,
          flex: 1,
          justifyContent: 'center',
        }}>
        <ActivityIndicator color={colors.action} />
      </View>
    );
  }

  // The redirect is the mechanism that retires the old chain, not a button
  // beside it: the deep link, every push destination, the header fallback and
  // load detail's own dismiss all pass through here.
  // Intents included: a driver who tapped "Arrived" offline is standing IN the
  // stop as far as this phone is concerned, and must land in the Workspace
  // rather than on a load detail whose button they have already pressed.
  if (shouldRedirectToStop(profile.role, load, loadIntents[id])) {
    return <Redirect href={stopRoute(id) as unknown as Href} />;
  }

  return (
    <>
      <Stack.Title>{load?.loadNumber ?? 'Load details'}</Stack.Title>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <LoadDetailScreen />
    </>
  );
}
