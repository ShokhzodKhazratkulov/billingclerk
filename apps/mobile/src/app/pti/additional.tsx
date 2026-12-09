import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ActionRow, FieldScreen, mobileLayout } from '@/design';

export default function AdditionalPtiRoute() {
  const { equipmentId } = useLocalSearchParams<{ equipmentId: string }>();
  const router = useRouter();
  return <FieldScreen contentContainerStyle={{ paddingHorizontal: mobileLayout.screenGutter, paddingVertical: mobileLayout.sectionGap, gap: mobileLayout.sectionGap }}><Stack.Screen options={{ title: 'Additional inspection' }} />
    <ActionRow title="Changed truck or trailer" detail="Record an inspection of the newly assigned rig" onPress={() => router.push({ pathname: '/pti/[type]', params: { type: 'PreTrip', purpose: 'changedRig', equipmentId } })} />
    <ActionRow title="Inspection after repair" detail="Record the condition after authorized repairs" onPress={() => router.push({ pathname: '/pti/[type]', params: { type: 'PostTrip', purpose: 'afterRepair', equipmentId } })} />
  </FieldScreen>;
}
