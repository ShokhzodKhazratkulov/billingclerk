import { router, Stack, useLocalSearchParams } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { useApp } from '@/providers/app-provider';
import { TripOverviewScreen } from '@/screens/trip-overview-screen';

export default function TripRouteScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getTrip } = useApp();
  const trip = getTrip(id);
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
          title: trip?.tripNumber ?? 'Trip',
        }}
      />
      <TripOverviewScreen tripId={id} />
    </>
  );
}
