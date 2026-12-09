import { Stack } from 'expo-router';
import { useMobilePalette } from '@/design';

export function TabStack({
  title,
  headerShown = true,
}: {
  title: string;
  headerShown?: boolean;
}) {
  const colors = useMobilePalette();

  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.canvas },
        headerBackButtonDisplayMode: 'minimal',
        headerLargeTitleEnabled: false,
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.ink,
        headerTitleStyle: { color: colors.ink },
      }}>
      <Stack.Screen name="index" options={{ headerShown, title }} />
    </Stack>
  );
}
