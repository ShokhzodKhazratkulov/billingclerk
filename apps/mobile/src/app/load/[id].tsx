import { Redirect, useLocalSearchParams } from 'expo-router';
import { loadRoute } from '@/navigation/routes';

export default function LegacyLoadRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Redirect href={loadRoute(id)} />;
}
