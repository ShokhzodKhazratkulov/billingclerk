import { Stack, useLocalSearchParams } from 'expo-router';
import { PtiPriorReportScreen } from '@/screens/pti-prior-report-screen';

export default function PtiPriorReportRoute() {
  const { type } = useLocalSearchParams<{ type: string }>();
  if (type !== 'PreTrip' && type !== 'PostTrip') return null;

  return (
    <>
      <Stack.Title>Last report</Stack.Title>
      <PtiPriorReportScreen type={type} />
    </>
  );
}
