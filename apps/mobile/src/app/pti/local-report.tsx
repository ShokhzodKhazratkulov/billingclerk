import { Stack, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { Text, View } from 'react-native';
import { FieldScreen, FieldAlert, useMobilePalette } from '@/design';
import { loadDraftForSync } from '@/pti/pti-repository';
export default function LocalPtiReportRoute() {
  const { draftKey } = useLocalSearchParams<{ draftKey: string }>();
  const query = useQuery({ queryKey: ['pti', 'saved-report', draftKey], queryFn: () => loadDraftForSync(draftKey ?? ''), networkMode: 'always' });
  const palette = useMobilePalette();
  const draft = query.data;
  return <FieldScreen contentContainerStyle={{ padding: 18, gap: 16 }}><Stack.Screen options={{ title: 'Saved inspection evidence' }} />
    <FieldAlert title="Saved on this phone" detail="This signed report has not been confirmed by the server. Its answers, signature and photos are preserved. It is separate from any report another device completed." />
    {draft ? <><Text style={{ color: palette.ink }}>{draft.equipmentLabel} · {draft.completedAt ? new Date(draft.completedAt).toLocaleString(undefined, { timeZone: draft.timeZone ?? undefined }) : 'Not submitted'}</Text>
      {Object.entries(draft.answers).map(([key, answer]) => <View key={key}><Text style={{ color: palette.ink }}>{key.replace(/[_:]+/g, ' ')}: {answer.result}</Text>{answer.note ? <Text style={{ color: palette.muted }}>{answer.note}</Text> : null}</View>)}
      {draft.signatureUri ? <Image source={{ uri: draft.signatureUri }} contentFit="contain" style={{ width: '100%', height: 160 }} accessibilityLabel="Saved driver signature" /> : null}
      {draft.photos.map((photo) => <Image key={photo.id} source={{ uri: photo.localUri }} contentFit="contain" style={{ width: '100%', aspectRatio: 4 / 3 }} accessibilityLabel="Saved inspection photo" />)}
    </> : query.error ? <FieldAlert title="Could not read the saved report" detail={query.error.message} /> : null}
  </FieldScreen>;
}
