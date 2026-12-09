import { Stack, useLocalSearchParams } from 'expo-router';
import { PtiReviewScreen } from '@/screens/pti-review-screen';

export default function PtiReviewRoute() {
  const { type } = useLocalSearchParams<{ type: string }>();
  if (type !== 'PreTrip' && type !== 'PostTrip') return null;

  return (
    <>
      <Stack.Title>Review & sign</Stack.Title>
      <PtiReviewScreen type={type} />
    </>
  );
}
