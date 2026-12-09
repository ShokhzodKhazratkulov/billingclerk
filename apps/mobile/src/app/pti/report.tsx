import { Stack, useLocalSearchParams } from 'expo-router';
import { PtiReportScreen } from '@/screens/pti-report-screen';
export default function PtiReportRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <><Stack.Screen options={{ title: 'Inspection report' }} /><PtiReportScreen id={id ?? ''} /></>;
}
