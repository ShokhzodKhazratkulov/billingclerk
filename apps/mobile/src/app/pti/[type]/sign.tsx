import { useLocalSearchParams } from 'expo-router';
import { PtiSignScreen } from '@/screens/pti-sign-screen';

export default function PtiSignRoute() {
  const { type } = useLocalSearchParams<{ type: string }>();
  if (type !== 'PreTrip' && type !== 'PostTrip') return null;

  return <PtiSignScreen type={type} />;
}
