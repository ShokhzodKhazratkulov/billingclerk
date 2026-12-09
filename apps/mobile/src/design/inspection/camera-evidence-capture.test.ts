import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImagePickerResult } from 'expo-image-picker';
import { mobileLightPalette } from '../foundation';
import { CameraEvidenceCapture, captureEvidencePhoto } from './camera-evidence-capture';

const native = vi.hoisted(() => ({
  isDevice: true,
  requestCamera: vi.fn<() => Promise<{ granted: boolean }>>(),
  requestPhotos: vi.fn<() => Promise<{ granted: boolean }>>(),
  launchCamera: vi.fn<() => Promise<ImagePickerResult>>(),
  launchPhotos: vi.fn<() => Promise<ImagePickerResult>>(),
  downscale: vi.fn<(uri: string) => Promise<string>>(),
  settings: vi.fn<() => Promise<void>>(),
  actions: new Map<string, { onPress: () => void; tone: string; disabled: boolean }>(),
}));

vi.mock('expo-device', () => ({ get isDevice() { return native.isDevice; } }));
vi.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: native.requestCamera,
  requestMediaLibraryPermissionsAsync: native.requestPhotos,
  launchCameraAsync: native.launchCamera,
  launchImageLibraryAsync: native.launchPhotos,
}));
vi.mock('@/inspection/photo-downscale', () => ({ downscaleForUpload: native.downscale }));
vi.mock('@/components/symbol-view', () => ({ SymbolView: () => null }));
vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const host = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return {
    View: host, Text: host, Platform: { OS: 'ios' },
    Linking: { openSettings: native.settings },
    StyleSheet: { create: (value: unknown) => value },
    useColorScheme: () => 'light',
  };
});
vi.mock('../mobile-components', async () => {
  const { createElement } = await import('react');
  return {
    FieldAction: (props: { label: string; onPress: () => void; tone: string; disabled: boolean }) => {
      native.actions.set(props.label, props);
      return createElement('button', { disabled: props.disabled }, props.label);
    },
  };
});

const picked: ImagePickerResult = {
  canceled: false,
  assets: [{ uri: 'file:///camera-original.jpg', width: 4032, height: 3024, type: 'image' }],
};

beforeEach(() => {
  vi.resetAllMocks();
  native.isDevice = true;
  native.actions.clear();
  native.requestCamera.mockResolvedValue({ granted: true });
  native.requestPhotos.mockResolvedValue({ granted: true });
  native.launchCamera.mockResolvedValue(picked);
  native.launchPhotos.mockResolvedValue(picked);
  native.downscale.mockResolvedValue('file:///scaled-evidence.jpg');
});

function renderCapture(onCaptured: (uri: string) => Promise<void>) {
  return renderToStaticMarkup(createElement(CameraEvidenceCapture, {
    accessibilityLayout: false, label: 'Air brake evidence', onCaptured, palette: mobileLightPalette,
  }));
}

describe('physical camera evidence', () => {
  it('renders a primary camera action on a phone and executes the native camera path', async () => {
    const saved = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const markup = renderCapture(saved);
    expect(markup).toContain('Take photo');
    expect(markup).not.toContain('Choose from Photos');
    expect(native.actions.get('Take photo')?.tone).toBe('primary');
    native.actions.get('Take photo')!.onPress();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith('file:///scaled-evidence.jpg'));
    expect(native.requestCamera).toHaveBeenCalledOnce();
    expect(native.launchCamera).toHaveBeenCalledWith({ mediaTypes: ['images'], allowsEditing: false, quality: 0.82 });
    expect(native.requestPhotos).not.toHaveBeenCalled();
    expect(native.launchPhotos).not.toHaveBeenCalled();
  });

  it('does not resolve capture until downscale and durable onCaptured both finish', async () => {
    let finishScale!: (value: string) => void;
    let finishSave!: () => void;
    native.downscale.mockReturnValue(new Promise((resolve) => { finishScale = resolve; }));
    const saved = vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    let complete = false;
    const attempt = captureEvidencePhoto('camera', saved).then((result) => { complete = true; return result; });
    await vi.waitFor(() => expect(native.downscale).toHaveBeenCalledWith('file:///camera-original.jpg'));
    expect(saved).not.toHaveBeenCalled();
    finishScale('file:///scaled.jpg');
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith('file:///scaled.jpg'));
    expect(complete).toBe(false);
    finishSave();
    expect(await attempt).toEqual({ notice: null, offerPhotos: false });
  });

  it('locks rapid action taps through the awaited evidence save and unlocks afterward', async () => {
    let finishSave!: () => void;
    const saved = vi.fn(() => new Promise<void>((resolve) => { finishSave = resolve; }));
    renderCapture(saved);
    const press = native.actions.get('Take photo')!.onPress;
    press();
    press();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
    press();
    expect(native.launchCamera).toHaveBeenCalledOnce();
    finishSave();
    await Promise.resolve();
    await Promise.resolve();
    press();
    await vi.waitFor(() => expect(native.launchCamera).toHaveBeenCalledTimes(2));
    finishSave();
  });

  it('permission denial offers Photos and Settings without launching or saving', async () => {
    native.requestCamera.mockResolvedValue({ granted: false });
    const saved = vi.fn();
    const attempt = await captureEvidencePhoto('camera', saved);
    expect(attempt.offerPhotos).toBe(true);
    expect(attempt.notice?.recovery).toBe('settings');
    expect(attempt.notice?.message).toContain('Camera access is off');
    expect(native.launchCamera).not.toHaveBeenCalled();
    expect(native.downscale).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

  it('cancel is quiet and never downscales or saves a nonexistent photo', async () => {
    native.launchCamera.mockResolvedValue({ canceled: true, assets: null });
    const saved = vi.fn();
    expect(await captureEvidencePhoto('camera', saved)).toEqual({ notice: null, offerPhotos: false });
    expect(native.downscale).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });

  it.each(['ERR_UNAVAILABLE', 'ERR_MISSING_ACTIVITY_TO_HANDLE_INTENT'])(
    'offers Photos for measured camera capability refusal %s without inventing a hardware claim', async (code) => {
      native.launchCamera.mockRejectedValue({ code });
      const result = await captureEvidencePhoto('camera', vi.fn());
      expect(result.offerPhotos).toBe(true);
      expect(result.notice?.message).toContain('could not be opened');
      expect(result.notice?.message).not.toContain('no camera hardware');
      expect(result.notice?.recovery).toBe('none');
    }
  );

  it('permission revoked between request and launch offers the permission remedy', async () => {
    native.launchCamera.mockRejectedValue({ code: 'ERR_MISSING_CAMERA_PERMISSION' });
    const result = await captureEvidencePhoto('camera', vi.fn());
    expect(result.offerPhotos).toBe(true);
    expect(result.notice?.recovery).toBe('settings');
  });

  it('storage and ordinary picker failures do not masquerade as missing camera hardware', async () => {
    const diskError = Object.assign(new Error('Evidence storage is full.'), { code: 'ERR_UNAVAILABLE' });
    const saveFailed = await captureEvidencePhoto('camera', vi.fn().mockRejectedValue(diskError));
    expect(saveFailed.offerPhotos).toBe(false);
    expect(saveFailed.notice).toEqual({ kind: 'error', message: 'Evidence storage is full.', recovery: 'none' });
    native.launchCamera.mockRejectedValue(new Error('Camera session was interrupted.'));
    const pickerFailed = await captureEvidencePhoto('camera', vi.fn());
    expect(pickerFailed.offerPhotos).toBe(false);
    expect(pickerFailed.notice?.message).toBe('Camera session was interrupted.');
  });
});

describe('Photos fallback', () => {
  it('the simulator offers and executes Photos without asking for camera access', async () => {
    native.isDevice = false;
    const saved = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const markup = renderCapture(saved);
    expect(markup).toContain('simulator has no camera hardware');
    expect(markup).not.toContain('Take photo');
    expect(native.actions.get('Choose from Photos')?.tone).toBe('primary');
    native.actions.get('Choose from Photos')!.onPress();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith('file:///scaled-evidence.jpg'));
    expect(native.launchPhotos).toHaveBeenCalledOnce();
    expect(native.requestCamera).not.toHaveBeenCalled();
    expect(native.launchCamera).not.toHaveBeenCalled();
  });

  it('even a direct camera action cannot launch camera on Simulator', async () => {
    native.isDevice = false;
    expect((await captureEvidencePhoto('camera', vi.fn())).offerPhotos).toBe(true);
    expect(native.requestCamera).not.toHaveBeenCalled();
    expect(native.launchCamera).not.toHaveBeenCalled();
  });

  it('library permission denial offers Settings, while cancellation stays quiet', async () => {
    native.requestPhotos.mockResolvedValue({ granted: false });
    const saved = vi.fn();
    const denied = await captureEvidencePhoto('photos', saved);
    expect(denied.notice?.recovery).toBe('settings');
    expect(native.launchPhotos).not.toHaveBeenCalled();
    native.requestPhotos.mockResolvedValue({ granted: true });
    native.launchPhotos.mockResolvedValue({ canceled: true, assets: null });
    const canceled = await captureEvidencePhoto('photos', saved);
    expect(canceled.notice).toBeNull();
    expect(canceled.offerPhotos).toBeUndefined();
    expect(saved).not.toHaveBeenCalled();
  });
});
