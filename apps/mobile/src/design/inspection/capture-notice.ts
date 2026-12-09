export interface CaptureNotice {
  kind: 'info' | 'error';
  message: string;
  recovery: 'none' | 'settings';
}

export function noticeOffersSettings(
  notice: CaptureNotice | null
): boolean {
  return notice?.kind === 'error' && notice.recovery === 'settings';
}

export function cameraPermissionNotice(): CaptureNotice {
  return {
    kind: 'error',
    message: 'Camera access is off. Enable it in Settings to take a photo, or choose one from Photos.',
    recovery: 'settings',
  };
}

/**
 * Expo 57's native exceptions have explicit codes. Only these camera-stage
 * failures justify Photos fallback; a failed evidence save says nothing about
 * the camera's hardware or permissions.
 */
export function cameraFallbackNotice(cause: unknown): CaptureNotice | null {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause
    ? cause.code
    : undefined;
  if (code === 'ERR_MISSING_CAMERA_PERMISSION' || code === 'ERR_USER_REJECTED_PERMISSIONS') {
    return cameraPermissionNotice();
  }
  if (code === 'ERR_UNAVAILABLE' || code === 'ERR_MISSING_ACTIVITY_TO_HANDLE_INTENT') {
    return {
      kind: 'error',
      message: 'The camera could not be opened on this device. Choose a photo below.',
      recovery: 'none',
    };
  }
  return null;
}
