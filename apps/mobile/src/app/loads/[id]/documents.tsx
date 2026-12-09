import { router, Stack, useLocalSearchParams } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { OfficeLoadDocumentsScreen } from '@/screens/office-load-documents-screen';

export default function OfficeLoadDocumentsRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return (
    <>
      <Stack.Screen options={{
        title: 'Load documents',
        headerLeft: router.canGoBack() ? undefined : () => <HeaderFallbackBackButton />,
      }} />
      <OfficeLoadDocumentsScreen loadId={id} />
    </>
  );
}
