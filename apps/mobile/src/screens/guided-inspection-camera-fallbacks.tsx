import { ActivityIndicator, Linking, Text, View } from 'react-native';
import * as Device from 'expo-device';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from '@/components/symbol-view';
import type { EdgeInsets } from 'react-native-safe-area-context';
import { FieldPressable, type useMobilePalette } from '@/design';
import { guidedCameraStyles as styles } from './guided-inspection-camera-screen.styles';

type Palette = ReturnType<typeof useMobilePalette>;

/**
 * The two non-capture states of the guided camera: waiting for the session and
 * permission to resolve, and the recovery screen shown when capture cannot
 * start. Both are pure presentation, split out of
 * `guided-inspection-camera-screen.tsx` to keep it under the LOC ceiling.
 */
export function GuidedCameraLoading({ palette }: { palette: Palette }) {
  return (
    <View style={[styles.screen, { backgroundColor: palette.mediaChrome }]}>
      <StatusBar hidden />
      <View style={styles.loading}>
        <ActivityIndicator color={palette.onMedia} size="large" />
        <Text style={[styles.loadingText, { color: palette.onMedia }]}>
          Preparing guided capture…
        </Text>
      </View>
    </View>
  );
}

export function GuidedCameraUnavailable({
  palette,
  insets,
  message,
  canAskAgain,
  onRequestPermission,
  onClose,
}: {
  palette: Palette;
  insets: EdgeInsets;
  message: string | null;
  canAskAgain: boolean;
  onRequestPermission: () => void;
  onClose: () => void;
}) {
  // A simulator has no camera hardware at all, so pointing the user at
  // Settings there would be a dead end.
  const deviceMessage = Device.isDevice
    ? 'Camera access is required for live inspection capture. You can return to the checklist to choose existing evidence from Photos.'
    : 'The iOS Simulator has no camera hardware. Return to the checklist and choose evidence from Photos.';

  return (
    <View style={[styles.screen, { backgroundColor: palette.mediaChrome }]}>
      <StatusBar hidden />
      <View
        style={[
          styles.recovery,
          {
            paddingLeft: Math.max(insets.left, 24),
            paddingRight: Math.max(insets.right, 24),
          },
        ]}>
        <View
          accessibilityRole="alert"
          style={[
            styles.recoveryCard,
            {
              backgroundColor: palette.mediaScrim,
              borderColor: palette.instrumentLine,
            },
          ]}>
          <SymbolView name="camera.fill" size={30} tintColor={palette.instrumentAction} />
          <Text style={[styles.recoveryTitle, { color: palette.onMedia }]}>
            Guided camera unavailable
          </Text>
          <Text style={[styles.recoveryBody, { color: palette.onMedia }]}>
            {message ?? deviceMessage}
          </Text>
          <View style={styles.recoveryActions}>
            {Device.isDevice ? (
              <FieldPressable
                accessibilityRole="button"
                onPress={() =>
                  void (canAskAgain
                    ? onRequestPermission()
                    : Linking.openSettings())
                }
                restColor={palette.instrumentAction}
                style={styles.recoveryButton}>
                <Text
                  style={[
                    styles.recoveryButtonText,
                    { color: palette.onInstrumentAction },
                  ]}>
                  {canAskAgain ? 'Allow Camera' : 'Open Settings'}
                </Text>
              </FieldPressable>
            ) : null}
            {/* Quiet secondary on the Midnight chassis: a filled instrument
                surface, not an outline — the sweep's "no bare hairline
                border" rule applies here too. */}
            <FieldPressable
              accessibilityRole="button"
              onPress={onClose}
              restColor={palette.instrument}
              style={styles.recoveryButton}>
              <Text
                style={[styles.recoveryButtonText, { color: palette.onMedia }]}>
                Return to checklist
              </Text>
            </FieldPressable>
          </View>
        </View>
      </View>
    </View>
  );
}
