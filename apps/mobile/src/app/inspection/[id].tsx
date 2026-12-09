import { useCallback } from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { loadRoute, tripStopRoute } from '@/navigation/routes';
import { parseInspectionScope } from '@/navigation/inspection-route-context';
import { InspectionScreen } from '@/screens/inspection-screen';

export default function InspectionRoute() {
  const router = useRouter();
  const { id, phase, tripId, stopId, movementId } = useLocalSearchParams<{
    id: string;
    phase?: string;
    tripId?: string;
    stopId?: string;
    movementId?: string;
  }>();
  const scope = parseInspectionScope({ tripId, stopId, movementId });
  const closeInspection = useCallback(() => {
    router.dismissTo(
      scope.kind === 'trip'
        ? tripStopRoute(scope.tripScope.tripId, scope.tripScope.stopId)
        : loadRoute(id)
    );
  }, [id, router, scope]);
  const title = phase === 'Delivery' ? 'Delivery inspection' : 'Pickup inspection';

  return (
    <>
      <Stack.Title>{title}</Stack.Title>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          accessibilityHint="Returns to the load without discarding saved evidence"
          accessibilityLabel="Close inspection"
          onPress={closeInspection}>
          Close
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <InspectionScreen onClose={closeInspection} />
    </>
  );
}
