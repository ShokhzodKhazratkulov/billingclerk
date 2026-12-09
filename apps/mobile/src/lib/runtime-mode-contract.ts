export const MOBILE_RELEASE_RUNTIME_VERSION =
  'billingclerk-release-runtime-v1';

export interface MobileRuntimeModes {
  cameraPreview: boolean;
  demoMode: boolean;
  phase5Qa: boolean;
}

interface RuntimeModeInputs {
  cameraPreviewOverride?: string;
  demoModeOverride?: string;
  isDevelopment: boolean;
  phase5QaOverride?: string;
  signedContract: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveMobileRuntimeModes({
  cameraPreviewOverride,
  demoModeOverride,
  isDevelopment,
  phase5QaOverride,
  signedContract,
}: RuntimeModeInputs): MobileRuntimeModes {
  if (isDevelopment) {
    return {
      cameraPreview: cameraPreviewOverride === 'true',
      demoMode: demoModeOverride === 'true',
      phase5Qa: phase5QaOverride === 'true',
    };
  }
  if (
    !isRecord(signedContract) ||
    signedContract.version !== MOBILE_RELEASE_RUNTIME_VERSION
  ) {
    return {
      cameraPreview: false,
      demoMode: false,
      phase5Qa: false,
    };
  }
  return {
    cameraPreview: signedContract.cameraPreview === true,
    demoMode: signedContract.demoMode === true,
    phase5Qa: signedContract.phase5Qa === true,
  };
}
