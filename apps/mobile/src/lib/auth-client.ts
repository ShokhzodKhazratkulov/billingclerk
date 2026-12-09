import { expoClient } from '@better-auth/expo/client';
import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { createAuthClient } from 'better-auth/react';
import { resolveApiOrigin } from './api-origin';

const releaseApiOrigin: unknown =
  Constants.expoConfig?.extra?.releaseApiOrigin;

export const apiOrigin = resolveApiOrigin({
  isDevelopment: __DEV__,
  developmentOverride: process.env.EXPO_PUBLIC_API_ORIGIN,
  releaseApiOrigin,
});

/**
 * The session request runs BEFORE anything renders, so it decides whether the
 * app starts at all. A cold launch while offline hung on the splash screen
 * indefinitely: iOS leaves the socket waiting on a dead network, the session
 * never settles, `isReady` never flips, and the driver sees an app that simply
 * does not open — with a valid cached session and a full offline snapshot both
 * sitting on disk, unreachable, because nothing ever gave up waiting.
 *
 * The deadline is applied in `providers/app-provider.tsx`, NOT here: this file
 * is the audited auth boundary, and `verify-ios-network-source-contract.mjs`
 * rejects any network primitive in it that has not been reviewed. Injecting a
 * custom fetch here (correctly) failed that gate.
 */
export const authClient = createAuthClient({
  baseURL: apiOrigin,
  plugins: [
    expoClient({
      scheme: 'billingclerk',
      storagePrefix: 'billingclerk',
      storage: SecureStore,
    }),
  ],
});
