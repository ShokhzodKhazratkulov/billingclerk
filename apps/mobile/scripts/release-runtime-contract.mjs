export const RELEASE_RUNTIME_CONTRACT_KEY =
  'releaseRuntimeContract';

export const RELEASE_RUNTIME_CONTRACT = Object.freeze({
  cameraPreview: false,
  demoMode: false,
  phase5Qa: false,
  version: 'billingclerk-release-runtime-v1',
});

export const RELEASE_UNSAFE_PUBLIC_ENV = Object.freeze([
  'EXPO_PUBLIC_CAMERA_PREVIEW',
  'EXPO_PUBLIC_DEMO_MODE',
  'EXPO_PUBLIC_PHASE5_QA',
]);
