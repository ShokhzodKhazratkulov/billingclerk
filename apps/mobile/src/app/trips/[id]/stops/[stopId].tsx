import { router, Stack, useLocalSearchParams } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { useApp } from '@/providers/app-provider';
import { TripStopScreen } from '@/screens/trip-stop-screen';

export default function TripStopRouteScreen() {
  const { id, stopId } = useLocalSearchParams<{ id: string; stopId: string }>();
  const { getTrip } = useApp();
  const stop = getTrip(id)?.stops.find((candidate) => candidate.id === stopId);
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
          title: stop?.name ?? 'Trip stop',
        }}
      />
      <TripStopScreen stopId={stopId} tripId={id} />
    </>
  );
}
