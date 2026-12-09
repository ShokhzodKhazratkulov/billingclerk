import { Redirect } from 'expo-router';
import { initialTabForRole } from '@/navigation/role-navigation';
import { useApp } from '@/providers/app-provider';

/**
 * M-38: this used to redirect every role to `/(tabs)/today` unconditionally.
 * A dispatcher's `today` tab is hidden (see `role-navigation.ts`), so that
 * role cold-started on a tab it could never navigate back to once it left.
 *
 * `useApp()` only has a real `profile.role` once `isReady` — before that it
 * is `fallbackProfile()`'s placeholder role, which is not a role the tab bar
 * bothers to define a real cold-start destination for. Rendering nothing
 * until `isReady` avoids redirecting through a role the app has not actually
 * resolved yet; `AppGate` (the parent) already owns the loading/auth screens
 * for that window, so this route just waits its turn.
 */
export default function Index() {
  const { isReady, profile } = useApp();
  if (!isReady) return null;
  return <Redirect href={`/(tabs)/${initialTabForRole(profile.role)}`} />;
}
