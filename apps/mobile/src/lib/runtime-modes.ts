import Constants from 'expo-constants';
import { resolveMobileRuntimeModes } from './runtime-mode-contract';

const signedContract: unknown =
  Constants.expoConfig?.extra?.releaseRuntimeContract;

export const mobileRuntimeModes = resolveMobileRuntimeModes({
  cameraPreviewOverride: process.env.EXPO_PUBLIC_CAMERA_PREVIEW,
  demoModeOverride: process.env.EXPO_PUBLIC_DEMO_MODE,
  isDevelopment: __DEV__,
  phase5QaOverride: process.env.EXPO_PUBLIC_PHASE5_QA,
  signedContract,
});
