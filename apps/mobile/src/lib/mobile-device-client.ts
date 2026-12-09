import { apiRequest } from '@/lib/api';
import { mobileDeviceMetadata } from '@/lib/device-identity';
import { currentActorScope, sameActor, type ActorScope } from '@/lib/actor-scope';
import { nextMobileDeviceRegistrationSequence } from '@/lib/mobile-device-sequence';
import {
  mobileDeviceResponseSchema,
  mobileDeviceRevokeResponseSchema,
} from '@/lib/schemas';

let registrationSuspended = false;
let registrationGeneration = 0;
let registrationSequence = 0;
let registrationScope: ActorScope | null = null;
let registrationWrites: Promise<unknown> = Promise.resolve();
const activeRegistrations = new Set<Promise<boolean>>();
const registrationListeners = new Set<() => void>();

export function subscribeMobileDeviceRegistration(listener: () => void): () => void {
  registrationListeners.add(listener);
  return () => { registrationListeners.delete(listener); };
}

export interface MobileRegistrationLease {
  readonly generation: number;
  readonly sequence: number;
  readonly actor: ActorScope;
  readonly stillCurrent?: () => boolean;
}

/** Capture before permission/token work, not just before the eventual PUT. */
export function beginMobileDeviceRegistration(
  actor: ActorScope | null, stillCurrent?: () => boolean
): MobileRegistrationLease | null {
  if (registrationSuspended || !actor || !sameActor(actor, currentActorScope()) || stillCurrent?.() === false) return null;
  if (!sameActor(actor, registrationScope)) {
    registrationGeneration += 1;
    registrationScope = { ...actor };
  }
  return {
    generation: registrationGeneration,
    sequence: ++registrationSequence,
    actor: { ...actor },
    stillCurrent,
  };
}

export function isCurrentMobileDeviceRegistration(lease: MobileRegistrationLease): boolean {
  return !registrationSuspended &&
    lease.generation === registrationGeneration &&
    lease.sequence === registrationSequence &&
    sameActor(lease.actor, currentActorScope()) && lease.stillCurrent?.() !== false;
}

export function resumeMobileDeviceRegistration(): void {
  registrationGeneration += 1;
  registrationSuspended = false;
  for (const listener of registrationListeners) listener();
}

/** Close the token-listener/sign-out race: stop admitting new registrations,
 * then wait until every already-started PUT has released the server's
 * installation lock before sending DELETE. */
export async function suspendMobileDeviceRegistration(): Promise<void> {
  registrationSuspended = true;
  registrationGeneration += 1;
  for (const listener of registrationListeners) listener();
  await Promise.allSettled([...activeRegistrations]);
}

export async function registerMobileInstallation(
  expoPushToken: string | null,
  lease: MobileRegistrationLease
): Promise<boolean> {
  if (!isCurrentMobileDeviceRegistration(lease)) return false;
  // Serialize the writes as well as checking admission. A PUT already in flight
  // must finish before a newer null-token write, even if the network reorders it.
  const registration = registrationWrites.then(async () => {
    if (!isCurrentMobileDeviceRegistration(lease)) return false;
    const device = await mobileDeviceMetadata();
    if (!isCurrentMobileDeviceRegistration(lease)) return false;
    const registrationSequence = await nextMobileDeviceRegistrationSequence();
    if (!isCurrentMobileDeviceRegistration(lease)) return false;
    await apiRequest('/api/mobile/v1/devices', mobileDeviceResponseSchema, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: device.id,
        expoPushToken,
        appVersion: device.appVersion,
        platform: device.platform,
        registrationSequence,
      }),
    });
    return isCurrentMobileDeviceRegistration(lease);
  });
  registrationWrites = registration.catch(() => undefined);
  activeRegistrations.add(registration);
  try {
    return await registration;
  } finally {
    activeRegistrations.delete(registration);
  }
}

/** Must run while the authenticated cookie still exists. Once it succeeds,
 * this installation cannot receive tenant notifications after local sign-out. */
export async function revokeMobileInstallation(): Promise<void> {
  const revocation = registrationWrites.then(async () => {
    const device = await mobileDeviceMetadata();
    const registrationSequence = await nextMobileDeviceRegistrationSequence();
    await apiRequest('/api/mobile/v1/devices', mobileDeviceRevokeResponseSchema, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installationId: device.id,
        platform: device.platform,
        registrationSequence,
      }),
    });
  });
  registrationWrites = revocation.catch(() => undefined);
  await revocation;
}
