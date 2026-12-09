import { useCallback } from 'react';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { mobileRoutes } from '@/navigation/routes';
import { PtiWalkScreen } from '@/screens/pti-walk-screen';

export default function PtiChecklistRoute() {
  const router = useRouter();
  const { type } = useLocalSearchParams<{ type: string }>();
  const close = useCallback(() => {
    router.dismissTo(mobileRoutes.today);
  }, [router]);
  if (type !== 'PreTrip' && type !== 'PostTrip') return null;
  const title = type === 'PreTrip' ? 'Pre-trip inspection' : 'Post-trip inspection';

  return (
    <>
      <Stack.Title>{title}</Stack.Title>
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          accessibilityHint="Returns to Today without discarding this checklist"
          accessibilityLabel="Close inspection"
          onPress={close}>
          Close
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <PtiWalkScreen type={type} />
    </>
  );
}
