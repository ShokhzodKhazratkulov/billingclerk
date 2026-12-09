import * as SecureStore from 'expo-secure-store';

const REGISTRATION_SEQUENCE_KEY = 'billingclerk.mobile.registration-sequence.v1';
const MAX_REGISTRATION_SEQUENCE = 2_147_483_647;
let allocations: Promise<unknown> = Promise.resolve();

/** Installation-wide, not actor-scoped: sign-out must never reset the server
 * ordering fence. Persist before returning so a crash cannot reuse a sent value.
 * Failed/stale attempts may burn a number; gaps are safe, reuse is not. */
export function nextMobileDeviceRegistrationSequence(): Promise<number> {
  const allocation = allocations.then(async () => {
    const stored = await SecureStore.getItemAsync(REGISTRATION_SEQUENCE_KEY);
    let current = 0;
    if (stored !== null) {
      if (!/^[1-9]\d*$/.test(stored)) {
        throw new Error('Notification registration sequence is invalid.');
      }
      current = Number(stored);
      if (!Number.isSafeInteger(current) || current > MAX_REGISTRATION_SEQUENCE) {
        throw new Error('Notification registration sequence is invalid.');
      }
    }
    if (current === MAX_REGISTRATION_SEQUENCE) {
      throw new Error('Notification registration sequence is exhausted.');
    }
    const next = current + 1;
    await SecureStore.setItemAsync(REGISTRATION_SEQUENCE_KEY, String(next));
    return next;
  });
  allocations = allocation.catch(() => undefined);
  return allocation;
}
