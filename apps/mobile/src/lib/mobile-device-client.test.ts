import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  registerMobileInstallation,
  beginMobileDeviceRegistration,
  resumeMobileDeviceRegistration,
  suspendMobileDeviceRegistration,
  revokeMobileInstallation,
} from './mobile-device-client';
import { bindActorScope } from './actor-scope';

const { apiRequest, mobileDeviceMetadata, sequenceStore } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
  mobileDeviceMetadata: vi.fn(),
  sequenceStore: {
    value: null as string | null,
    getItemAsync: vi.fn(),
    setItemAsync: vi.fn(),
  },
}));

vi.mock('@/lib/api', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));
vi.mock('@/lib/device-identity', () => ({
  mobileDeviceMetadata: (...args: unknown[]) => mobileDeviceMetadata(...args),
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: sequenceStore.getItemAsync,
  setItemAsync: sequenceStore.setItemAsync,
}));

beforeEach(() => {
  vi.resetAllMocks();
  apiRequest.mockResolvedValue(undefined);
  sequenceStore.value = null;
  sequenceStore.getItemAsync.mockImplementation(async () => sequenceStore.value);
  sequenceStore.setItemAsync.mockImplementation(async (_key: string, value: string) => { sequenceStore.value = value; });
  resumeMobileDeviceRegistration();
  bindActorScope({ userId: 'driver-a', orgId: 'company-a' });
  mobileDeviceMetadata.mockResolvedValue({
    id: 'install-123',
    appVersion: '1.0.0',
    platform: 'ios',
  });
});

describe('mobile registration suspension', () => {
  it('drains an admitted registration and refuses new work during sign-out', async () => {
    let finishRegistration: (() => void) | undefined;
    apiRequest.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRegistration = resolve;
        })
    );
    const lease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    expect(lease).not.toBeNull();
    if (!lease) throw new Error('Expected an admitted registration');
    const registration = registerMobileInstallation('ExpoPushToken[token-1]', lease);
    await vi.waitFor(() => expect(apiRequest).toHaveBeenCalledOnce());

    let suspensionSettled = false;
    const suspension = suspendMobileDeviceRegistration().then(() => {
      suspensionSettled = true;
    });
    await Promise.resolve();
    expect(suspensionSettled).toBe(false);

    finishRegistration?.();
    await Promise.all([registration, suspension]);
    expect(await registerMobileInstallation('ExpoPushToken[token-2]', lease)).toBe(false);
    expect(apiRequest).toHaveBeenCalledOnce();

    resumeMobileDeviceRegistration();
    // Resuming a new session must not revive a lease captured before sign-out.
    expect(await registerMobileInstallation('ExpoPushToken[token-2]', lease)).toBe(false);
    const resumedLease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!resumedLease) throw new Error('Expected resumed registration');
    apiRequest.mockResolvedValueOnce(undefined);
    await registerMobileInstallation(null, resumedLease);
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('checks the actor again after reading installation metadata', async () => {
    let finishMetadata: (() => void) | undefined;
    mobileDeviceMetadata.mockImplementationOnce(() => new Promise((resolve) => {
      finishMetadata = () => resolve({ id: 'install-123', appVersion: '1.0.0', platform: 'android' });
    }));
    const lease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!lease) throw new Error('Expected an admitted registration');
    const registration = registerMobileInstallation('ExpoPushToken[old-account]', lease);
    await vi.waitFor(() => expect(mobileDeviceMetadata).toHaveBeenCalledOnce());
    bindActorScope({ userId: 'driver-b', orgId: 'company-b' });
    finishMetadata?.();
    expect(await registration).toBe(false);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('persists each PUT and DELETE sequence before HTTP and preserves it across sign-out', async () => {
    const events: string[] = [];
    sequenceStore.setItemAsync.mockImplementation(async (_key: string, value: string) => {
      sequenceStore.value = value;
      events.push(`persist:${value}`);
    });
    apiRequest.mockImplementation(async (_path, _schema, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      events.push(`${init.method}:${body.registrationSequence}`);
      expect(body.platform).toBe('android');
    });
    mobileDeviceMetadata.mockResolvedValue({ id: 'install-123', appVersion: '1.0.0', platform: 'android' });
    const lease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!lease) throw new Error('Expected registration');
    await registerMobileInstallation('ExpoPushToken[first]', lease);
    await suspendMobileDeviceRegistration();
    await revokeMobileInstallation();
    resumeMobileDeviceRegistration();
    const resumed = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!resumed) throw new Error('Expected resumed registration');
    await registerMobileInstallation('ExpoPushToken[second]', resumed);
    expect(events).toEqual(['persist:1', 'PUT:1', 'persist:2', 'DELETE:2', 'persist:3', 'PUT:3']);
  });

  it('burns a persisted sequence if the lease changes before HTTP admission', async () => {
    let persist: (() => void) | undefined;
    sequenceStore.setItemAsync.mockImplementationOnce((_key: string, value: string) => new Promise<void>((resolve) => {
      persist = () => { sequenceStore.value = value; resolve(); };
    }));
    const lease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!lease) throw new Error('Expected registration');
    const registration = registerMobileInstallation('ExpoPushToken[stale]', lease);
    await vi.waitFor(() => expect(sequenceStore.setItemAsync).toHaveBeenCalledOnce());
    const newer = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!newer) throw new Error('Expected newer registration');
    persist?.();
    expect(await registration).toBe(false);
    expect(apiRequest).not.toHaveBeenCalled();
    apiRequest.mockResolvedValue(undefined);
    expect(await registerMobileInstallation(null, newer)).toBe(true);
    expect(JSON.parse(apiRequest.mock.calls[0][2].body).registrationSequence).toBe(2);
  });

  it('does not send PUT or DELETE when sequence persistence fails', async () => {
    sequenceStore.setItemAsync.mockRejectedValue(new Error('SecureStore write refused'));
    const lease = beginMobileDeviceRegistration({ userId: 'driver-a', orgId: 'company-a' });
    if (!lease) throw new Error('Expected registration');
    await expect(registerMobileInstallation('ExpoPushToken[unsent]', lease)).rejects.toThrow('SecureStore write refused');
    await expect(revokeMobileInstallation()).rejects.toThrow('SecureStore write refused');
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
