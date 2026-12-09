import { useLocalSearchParams } from 'expo-router';
import { LoadEditorScreen } from '@/screens/load-editor-screen';

export default function EditLoadRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <LoadEditorScreen loadId={id} />;
}
