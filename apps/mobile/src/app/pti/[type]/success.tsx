import { Stack, useLocalSearchParams } from 'expo-router';
import { PtiSuccessScreen } from '@/screens/pti-success-screen';

export default function PtiSuccessRoute() {
  const { type } = useLocalSearchParams<{ type: string }>();
  if (type !== 'PreTrip' && type !== 'PostTrip') return null;

  return (
    <>
      <Stack.Title>Inspection logged</Stack.Title>
      <PtiSuccessScreen type={type} />
    </>
  );
}
