import { router, Stack } from 'expo-router';
import { HeaderFallbackBackButton } from '@/components/header-fallback-back-button';
import { InboxScreen } from '@/screens/inbox-screen';

export default function MessagesRoute() {
  const canGoBack = router.canGoBack();

  return (
    <>
      {/* B2-2: this route has no tab bar of its own to escape through, so it
          keeps the ONE native header the root Stack already titles "Inbox" —
          `InboxScreen`'s own identity header (title + role pill) used to
          duplicate it underneath a blank native title band. `pushed` tells
          the screen to fold its count line into the list head instead and
          hand compose to this native header via `navigation.setOptions`. */}
      <Stack.Screen
        options={{
          headerLeft: canGoBack ? undefined : () => <HeaderFallbackBackButton />,
        }}
      />
      <InboxScreen pushed />
    </>
  );
}
