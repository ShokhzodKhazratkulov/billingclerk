import { describe, expect, it } from 'vitest';
import {
  MOBILE_RELEASE_RUNTIME_VERSION,
  resolveMobileRuntimeModes,
} from './runtime-mode-contract';

const disabledModes = {
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
};

describe('resolveMobileRuntimeModes', () => {
  it('allows explicit QA overrides only in development', () => {
    expect(
      resolveMobileRuntimeModes({
        cameraPreviewOverride: 'true',
        demoModeOverride: 'true',
        isDevelopment: true,
        phase5QaOverride: 'true',
        signedContract: undefined,
      })
    ).toEqual({
      cameraPreview: true,
      demoMode: true,
      phase5Qa: true,
    });
  });

  it('ignores inherited public overrides in Release', () => {
    expect(
      resolveMobileRuntimeModes({
        cameraPreviewOverride: 'true',
        demoModeOverride: 'true',
        isDevelopment: false,
        phase5QaOverride: 'true',
        signedContract: {
          cameraPreview: false,
          demoMode: false,
          phase5Qa: false,
          version: MOBILE_RELEASE_RUNTIME_VERSION,
        },
      })
    ).toEqual(disabledModes);
  });

  it('fails closed when the signed Release contract is absent or unknown', () => {
    for (const signedContract of [
      undefined,
      null,
      'unsafe',
      { version: 'unknown', demoMode: true },
    ]) {
      expect(
        resolveMobileRuntimeModes({
          isDevelopment: false,
          signedContract,
        })
      ).toEqual(disabledModes);
    }
  });
});
