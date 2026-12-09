import * as Location from 'expo-location';
import type { ExternalInspectionLocation } from '@billingclerk/shared/external-inspection/contract';

export async function captureExternalInspectionLocation(): Promise<ExternalInspectionLocation> {
  const unavailable: ExternalInspectionLocation = { status: 'unavailable', lat: null, lng: null, accuracyM: null, fixedAt: null };
  try {
    let permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) return { ...unavailable, status: 'denied' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const fix = await Promise.race([
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 8_000); }),
      ]);
      if (!fix) return unavailable;
      return { status: 'captured', lat: fix.coords.latitude, lng: fix.coords.longitude,
        accuracyM: fix.coords.accuracy, fixedAt: new Date(fix.timestamp).toISOString() };
    } finally { if (timer) clearTimeout(timer); }
  } catch { return unavailable; }
}
