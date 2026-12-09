import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { AppGate } from '@/components/app-gate';
import { MobileDeviceRegistrar } from '@/components/mobile-device-registrar';
import { useMobilePalette } from '@/design';
import { AppProvider } from '@/providers/app-provider';
import { OfflineSyncProvider } from '@/providers/offline-sync-provider';
import { AppQueryProvider } from '@/providers/query-provider';

export default function RootLayout() {
  const colors = useMobilePalette();
  const dark = colors.scheme === 'dark';
  const baseTheme = dark ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...baseTheme,
    colors: {
      ...baseTheme.colors,
      primary: colors.action,
      background: colors.canvas,
      card: colors.surface,
      text: colors.ink,
      border: colors.line,
      notification: colors.action,
    },
  };

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={navigationTheme}>
        <AppQueryProvider>
          <AppProvider>
            <OfflineSyncProvider>
              <AppGate>
                <MobileDeviceRegistrar />
                <Stack
                screenOptions={{
                  contentStyle: { backgroundColor: colors.canvas },
                  // M-19: with no explicit title, the back button's label (and
                  // what VoiceOver announces for it) falls back to the PREVIOUS
                  // screen's route name — so a screen pushed from `(tabs)`
                  // (whose own Stack.Screen is `headerShown: false`, never
                  // setting a title) reads back as the literal route-group
                  // name "(tabs)". `headerBackButtonDisplayMode: 'minimal'`
                  // already hides that label visually (chevron-only), but the
                  // accessibility label is built from `headerBackTitle`
                  // independently of display mode — expo-router 57's
                  // `NativeStackNavigationOptions` (see
                  // `node_modules/expo-router/build/react-navigation/native-stack/types.d.ts`)
                  // exposes no separate `headerBackAccessibilityLabel` or
                  // `headerBackTitleVisible`, so this is the only lever: pin
                  // every root-stack back button to "Back" regardless of what
                  // screen it is leaving.
                  headerBackTitle: 'Back',
                  headerBackButtonDisplayMode: 'minimal',
                  headerLargeTitleEnabled: false,
                  headerShadowVisible: false,
                  headerStyle: { backgroundColor: colors.surface },
                  headerTintColor: colors.ink,
                  orientation: 'portrait_up',
                }}>
                <Stack.Screen name="index" options={{ headerShown: false }} />
                <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                <Stack.Screen name="load/[id]" options={{ headerShown: false }} />
                <Stack.Screen name="loads/[id]" options={{ title: 'Load details' }} />
                <Stack.Screen name="loads/new" options={{ title: 'New load', headerBackButtonMenuEnabled: false }} />
                <Stack.Screen name="loads/[id]/edit" options={{ title: 'Edit load', headerBackButtonMenuEnabled: false }} />
                <Stack.Screen name="loads/[id]/documents" options={{ title: 'Documents' }} />
                <Stack.Screen name="trips/[id]" options={{ title: 'Trip' }} />
                <Stack.Screen
                  name="trips/[id]/stops/[stopId]"
                  options={{ title: 'Trip stop' }}
                />
                <Stack.Screen name="loads/[id]/stop/index" options={{ title: 'This stop' }} />
                <Stack.Screen
                  name="loads/[id]/stop/closeout"
                  options={{ title: 'Close out stop' }}
                />
                <Stack.Screen name="messages" options={{ title: 'Inbox' }} />
                <Stack.Screen
                  name="conversation/[id]"
                  options={{ title: 'Operations message' }}
                />
                <Stack.Screen
                  name="settlements/latest"
                  options={{ title: 'Latest statement' }}
                />
                <Stack.Screen name="design-system" options={{ title: 'Mobile system' }} />
                <Stack.Screen
                  name="inspection/[id]"
                  options={{
                    gestureEnabled: false,
                    headerBackVisible: false,
                    presentation: 'fullScreenModal',
                    title: 'Inspection',
                  }}
                />
                <Stack.Screen
                  name="inspection/[id]/camera"
                  options={{
                    gestureEnabled: false,
                    headerShown: false,
                    orientation: 'landscape',
                    presentation: 'fullScreenModal',
                  }}
                />
                <Stack.Screen
                  name="inspection/[id]/condition"
                  options={{
                    // Portrait-locked in its own right. The camera one level up
                    // is landscape, and a route that inherits it would hand the
                    // driver a sideways diagram; the sheet this replaces carried
                    // its own orientation table for the same reason.
                    orientation: 'portrait_up',
                    // DO NOT add `gestureEnabled: false` or
                    // `headerBackVisible: false` here. The route two entries
                    // below does both, and copying it onto this one would be a
                    // defect, not consistency: this screen's Done button
                    // REFUSES until the driver states the vehicle's condition,
                    // and one of the states with no remedy on this screen is
                    // missing photos — whose remedy is the camera, which is
                    // behind the back button. Sealing the exit turns a soft
                    // prompt into a trap on a phone that may be in a customer's
                    // hand (defect class C-26). The gate that actually protects
                    // the record is `canFinish`, which refuses the SIGNATURE.
                    title: 'Vehicle condition',
                  }}
                />
                <Stack.Screen
                  name="pti/[type]/index"
                  options={{
                    gestureEnabled: false,
                    headerBackVisible: false,
                    presentation: 'fullScreenModal',
                    title: 'Inspection',
                  }}
                />
                <Stack.Screen
                  name="pti/[type]/prior"
                  options={{
                    // 396.13(b) is a GATE. Back-swiping out of it would leave
                    // the driver in the walk with no certification on record,
                    // which is exactly the state the gate exists to prevent —
                    // the walk redirects straight back, so an enabled gesture
                    // would only produce a flicker.
                    gestureEnabled: false,
                    headerBackVisible: false,
                    title: 'Last report',
                  }}
                />
                <Stack.Screen name="pti/[type]/review" options={{ title: 'Review & sign' }} />
                <Stack.Screen
                  name="pti/[type]/sign"
                  options={{
                    // C-75. The signing surface is a screen of its own, with no
                    // scrolling ancestor to steal the stroke, and landscape so a
                    // signature has room to be a signature. Same mechanism as
                    // `inspection/[id]/camera` above: the root
                    // `screenOptions.orientation: 'portrait_up'` is overridden
                    // per route. `gestureEnabled: false` so a swipe-back cannot
                    // be mistaken for a pen stroke — Cancel is the way out.
                    gestureEnabled: false,
                    headerShown: false,
                    orientation: 'landscape',
                    presentation: 'fullScreenModal',
                  }}
                />
                <Stack.Screen
                  name="pti/[type]/success"
                  options={{ gestureEnabled: false, headerBackVisible: false, title: 'Inspection status' }}
                />
                <Stack.Screen name="pti/history" options={{ title: 'Inspection history' }} />
                <Stack.Screen name="pti/defects" options={{ title: 'Open PTI defects' }} />
                </Stack>
              </AppGate>
            </OfflineSyncProvider>
          </AppProvider>
        </AppQueryProvider>
        <StatusBar style={dark ? 'light' : 'dark'} />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
