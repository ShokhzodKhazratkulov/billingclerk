import * as Location from 'expo-location';
import { PTI_LOCATION_MAX_ACCURACY_METERS, PTI_LOCATION_MAX_AGE_MS, type PtiLocationEvidence } from '@billingclerk/shared/pti-policy-contract';
import { mutateStore, type PtiDraft } from './pti-store';

export async function capturePtiLocation(): Promise<{ lat: number | null; lng: number | null; evidence: PtiLocationEvidence }> {
  const empty = (status: PtiLocationEvidence['status']) => ({ lat: null, lng: null, evidence: { status, capturedAt: null, accuracy: null } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) return empty('denied');
    const fix = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 12_000); }),
    ]);
    if (!fix) return empty('timeout');
    const accuracy = fix.coords.accuracy;
    const fresh = Math.abs(Date.now() - fix.timestamp) <= PTI_LOCATION_MAX_AGE_MS;
    return {
      lat: fix.coords.latitude, lng: fix.coords.longitude,
      evidence: { status: fresh && accuracy !== null && accuracy <= PTI_LOCATION_MAX_ACCURACY_METERS ? 'captured' : 'inaccurate', capturedAt: new Date(fix.timestamp).toISOString(), accuracy },
    };
  } catch { return empty('unavailable'); }
  finally { if (timer) clearTimeout(timer); }
}

export async function captureAndSavePtiLocation(draft: PtiDraft): Promise<void> {
  const result = await capturePtiLocation();
  await mutateStore((store) => {
    const current = store.drafts[draft.key];
    if (!current || current.clientMutationId !== draft.clientMutationId || current.completedAt !== null) throw new Error('This inspection has changed. Open its current signing step.');
    store.drafts[draft.key] = { ...current, lat: result.lat, lng: result.lng, locationEvidence: result.evidence, updatedAt: new Date().toISOString() };
  });
}
