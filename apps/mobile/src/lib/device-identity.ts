import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const DEVICE_ID_KEY = 'billingclerk.mobile.device-id.v1';

function randomToken(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function mobileDeviceMetadata() {
  const platform = Platform.OS;
  if (platform !== 'ios' && platform !== 'android') {
    throw new Error('Mobile device registration requires iOS or Android.');
  }
  let id = await SecureStore.getItemAsync(DEVICE_ID_KEY);
  if (!id) {
    id = randomToken(platform);
    await SecureStore.setItemAsync(DEVICE_ID_KEY, id);
  }
  return {
    id,
    platform,
    appVersion: Constants.expoConfig?.version ?? '1.0.0',
  };
}

export function workflowRequestId(deviceId: string): string {
  return `${deviceId}:${randomToken('command')}`;
}
