import { useRef, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import * as Device from 'expo-device';
import * as ImagePicker from 'expo-image-picker';
import { SymbolView } from '@/components/symbol-view';
import { mobileRadius, mobileTypography, type MobilePalette } from '../foundation';
import { FieldAction } from '../mobile-components';
import { downscaleForUpload } from '@/inspection/photo-downscale';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  cameraFallbackNotice,
  cameraPermissionNotice,
  noticeOffersSettings,
  type CaptureNotice,
} from './capture-notice';

function simulatorNotice(): CaptureNotice {
  return {
    kind: 'info',
    message: `The simulator has no camera hardware. Choose a real photo below, or use a physical ${platformDeviceName} to test the camera.`,
    recovery: 'none',
  };
}

interface CaptureAttempt {
  notice: CaptureNotice | null;
  /** Undefined preserves the current camera fallback after a library action. */
  offerPhotos?: boolean;
}

/** Native picker → downscale → durable capture, awaited as one operation. */
export async function captureEvidencePhoto(
  source: 'camera' | 'photos',
  onCaptured: (uri: string) => Promise<void>
): Promise<CaptureAttempt> {
  if (source === 'camera' && !Device.isDevice) {
    return { notice: simulatorNotice(), offerPhotos: true };
  }
  const offerPhotos = source === 'camera' ? false : undefined;
  let saving = false;
  try {
    const permission = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      return source === 'camera'
        ? { notice: cameraPermissionNotice(), offerPhotos: true }
        : {
          notice: {
            kind: 'error',
            message: 'Photo access is off. Enable it in Settings to choose evidence.',
            recovery: 'settings',
          },
        };
    }
    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ['images'], allowsEditing: false, quality: 0.82,
    };
    const result = source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
    if (result.canceled) return { notice: null, offerPhotos };
    const uri = result.assets[0]?.uri;
    if (!uri) throw new Error('No photo was returned. Please try again.');
    saving = true;
    // Both shutter and Photos can return full-resolution originals. The
    // existing downscaler retains the original if re-encoding fails.
    await onCaptured(await downscaleForUpload(uri));
    return { notice: null, offerPhotos };
  } catch (cause) {
    const fallback = source === 'camera' && !saving ? cameraFallbackNotice(cause) : null;
    return {
      notice: fallback ?? {
        kind: 'error',
        message: cause instanceof Error ? cause.message : saving
          ? 'The photo could not be saved. Please try again.'
          : 'The photo could not be opened. Please try again.',
        recovery: 'none',
      },
      offerPhotos: fallback ? true : offerPhotos,
    };
  }
}

export function CameraEvidenceCapture({
  onCaptured,
  palette,
}: {
  accessibilityLayout: boolean;
  label: string;
  onCaptured: (uri: string) => Promise<void>;
  palette: MobilePalette;
}) {
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const [offerPhotos, setOfferPhotos] = useState(!Device.isDevice);
  const [notice, setNotice] = useState<CaptureNotice | null>(
    Device.isDevice ? null : simulatorNotice()
  );

  const capture = async (source: 'camera' | 'photos') => {
    // Ref locks synchronously: two taps before React renders cannot open two
    // native pickers or enqueue the same evidence twice.
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    setNotice(null);
    try {
      const result = await captureEvidencePhoto(source, onCaptured);
      setNotice(result.notice);
      if (result.offerPhotos !== undefined) setOfferPhotos(result.offerPhotos);
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };

  return (
    /* D2-5(a): actions remain on the canvas, without another wrapper card. */
    <View style={styles.capture}>
      {notice ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.notice,
            {
              backgroundColor:
                notice.kind === 'error' ? palette.dangerSoft : palette.infoSoft,
            },
          ]}>
          <SymbolView
            name={notice.kind === 'error' ? 'exclamationmark.triangle.fill' : 'info.circle.fill'}
            tintColor={notice.kind === 'error' ? palette.danger : palette.info}
            size={19}
          />
          <Text
            maxFontSizeMultiplier={2}
            style={[
              styles.noticeText,
              { color: notice.kind === 'error' ? palette.danger : palette.info },
            ]}>
            {notice.message}
          </Text>
        </View>
      ) : null}

      {Device.isDevice ? (
        <FieldAction
          disabled={working}
          label="Take photo"
          onPress={() => void capture('camera')}
          tone="primary"
        />
      ) : null}

      {offerPhotos ? (
        <FieldAction
          disabled={working}
          label="Choose from Photos"
          onPress={() => void capture('photos')}
          tone={Device.isDevice ? 'secondary' : 'primary'}
        />
      ) : null}

      {noticeOffersSettings(notice) ? (
        <FieldAction
          disabled={working}
          label="Open Settings"
          onPress={() => void Linking.openSettings().catch(() => setNotice({
            kind: 'error',
            message: 'Settings could not be opened. Open your device Settings to change photo or camera access.',
            recovery: 'settings',
          }))}
          tone="secondary"
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  capture: { gap: 10 },
  notice: {
    minHeight: 44,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  // Migrated to canonical roles (§F composition rebuild) — `label` (13/600)
  // and `bodyStrong` (15/600) are the nearest matches to the four local
  // literals this file carried.
  noticeText: { flex: 1, ...mobileTypography.label },
});
