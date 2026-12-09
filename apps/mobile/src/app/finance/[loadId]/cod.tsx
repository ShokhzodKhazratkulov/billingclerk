import { router, Stack, useLocalSearchParams } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { parseInspectionScope } from '@/navigation/inspection-route-context';
import { CodReportScreen } from '@/screens/cod-report-screen';

export default function CodReportRoute() {
  const { loadId, tripId, stopId, movementId } = useLocalSearchParams<{
    loadId: string;
    tripId?: string;
    stopId?: string;
    movementId?: string;
  }>();
  const scope = parseInspectionScope({ tripId, stopId, movementId });
  const canGoBack = router.canGoBack();

  return (
    <>
      <Stack.Screen
        options={{
          title: 'Report COD',
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <CodReportScreen
        loadId={loadId}
        routeScope={scope.kind === 'trip' ? scope.tripScope : null}
        routeScopeInvalid={scope.kind === 'invalid'}
      />
    </>
  );
}
