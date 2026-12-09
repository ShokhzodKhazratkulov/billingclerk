import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let refreshNotificationRegistration: typeof import('./notification-registration').refreshNotificationRegistration;
let registerCurrentNotificationState: typeof import('./notification-registration').registerCurrentNotificationState;
let devices: typeof import('./mobile-device-client');
let actors: typeof import('./actor-scope');

const mocks = vi.hoisted(() => ({
  constants: {
    expoConfig: { extra: { enablePushNotifications: true } },
    easConfig: { projectId: 'expo-project' } as { projectId: string } | null,
  },
  isDevice: true,
  platform: 'android',
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  setNotificationChannelAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  apiRequest: vi.fn(),
  sequence: null as string | null,
}));

vi.mock('expo-constants', () => ({ default: mocks.constants }));
vi.mock('expo-device', () => ({ get isDevice() { return mocks.isDevice; } }));
vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.platform; } } }));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: mocks.getPermissionsAsync,
  requestPermissionsAsync: mocks.requestPermissionsAsync,
  setNotificationChannelAsync: mocks.setNotificationChannelAsync,
  getExpoPushTokenAsync: mocks.getExpoPushTokenAsync,
  AndroidImportance: { HIGH: 4 },
}));
vi.mock('@/lib/api', () => ({ apiRequest: mocks.apiRequest }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async () => mocks.sequence,
  setItemAsync: async (_key: string, value: string) => { mocks.sequence = value; },
}));
vi.mock('@/lib/device-identity', () => ({
  mobileDeviceMetadata: async () => ({ id: 'test-installation', platform: 'android', appVersion: '1.0.0' }),
}));

const granted = {
  status: 'granted', granted: true, canAskAgain: true, expires: 'never',
};

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  mocks.isDevice = true;
  mocks.sequence = null;
  mocks.platform = 'android';
  mocks.constants.expoConfig.extra.enablePushNotifications = true;
  mocks.constants.easConfig = { projectId: 'expo-project' };
  mocks.getPermissionsAsync.mockResolvedValue(granted);
  mocks.requestPermissionsAsync.mockResolvedValue(granted);
  mocks.setNotificationChannelAsync.mockResolvedValue({ id: 'dispatch' });
  mocks.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExpoPushToken[synthetic]' });
  mocks.apiRequest.mockResolvedValue(undefined);
  ({ refreshNotificationRegistration, registerCurrentNotificationState } = await import('./notification-registration'));
  devices = await import('./mobile-device-client');
  actors = await import('./actor-scope');
  actors.bindActorScope({ userId: 'driver-a', orgId: 'company-a' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function writes(): unknown[] {
  return mocks.apiRequest.mock.calls
    .filter((call) => call[2].method === 'PUT')
    .map((call) => JSON.parse(call[2].body).expoPushToken);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

describe('notification registration and settings recovery', () => {
  it('creates the Android channel before permission and token requests', async () => {
    const events: string[] = [];
    mocks.setNotificationChannelAsync.mockImplementation(async () => { events.push('channel'); });
    mocks.requestPermissionsAsync.mockImplementation(async () => { events.push('permission'); });
    mocks.getExpoPushTokenAsync.mockImplementation(async () => {
      events.push('token');
      return { data: 'ExpoPushToken[synthetic]' };
    });
    expect(await refreshNotificationRegistration(true)).toBe('enabled');
    expect(events[0]).toBe('channel');
    expect(events.indexOf('channel')).toBeLessThan(events.indexOf('permission'));
    expect(events.indexOf('permission')).toBeLessThan(events.indexOf('token'));
    expect(mocks.setNotificationChannelAsync).toHaveBeenCalledWith('dispatch', {
      name: 'Dispatch alerts', importance: 4,
    });
  });

  it('does not request permission when channel creation fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.setNotificationChannelAsync.mockRejectedValue(new Error('native failure'));
    expect(await refreshNotificationRegistration(true)).toBe('restart-required');
    expect(mocks.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('never reports enabled or clears the old token when native registration fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.getExpoPushTokenAsync.mockRejectedValue(Object.assign(
      new Error('Firebase details and ExpoPushToken[do-not-log]'),
      { code: 'E_REGISTRATION_FAILED' }
    ));
    expect(await refreshNotificationRegistration()).toBe('restart-required');
    expect(await refreshNotificationRegistration()).toBe('restart-required');
    expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith('[notifications] registration failed', 'E_REGISTRATION_FAILED');
    warning.mockRestore();
  });

  it('requires the installation PUT to finish before reporting enabled', async () => {
    let finish: (() => void) | undefined;
    mocks.apiRequest.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    let settled = false;
    const registration = refreshNotificationRegistration().then((state) => { settled = true; return state; });
    await vi.waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    finish?.();
    expect(await registration).toBe('enabled');
    expect(writes()).toEqual(['ExpoPushToken[synthetic]']);
  });

  it('keeps a failed API registration retryable and succeeds after connection recovery', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.apiRequest.mockRejectedValueOnce(new TypeError('Network request failed'));
    expect(await refreshNotificationRegistration()).toBe('retry');
    expect(writes()).not.toContain(null);
    expect(await refreshNotificationRegistration()).toBe('enabled');
    expect(mocks.requestPermissionsAsync).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('keeps an Expo token-server failure retryable without revoking the old token', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.getExpoPushTokenAsync.mockRejectedValueOnce({ code: 'ERR_NOTIFICATIONS_NETWORK_ERROR' });
    expect(await refreshNotificationRegistration()).toBe('retry');
    expect(mocks.apiRequest).not.toHaveBeenCalled();
    expect(await refreshNotificationRegistration()).toBe('enabled');
    warning.mockRestore();
  });

  it('fails closed when permission is granted but the Expo project is missing', async () => {
    mocks.constants.easConfig = null;
    expect(await registerCurrentNotificationState()).toBe('support-required');
    expect(mocks.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(mocks.apiRequest).not.toHaveBeenCalled();
  });

  it.each([
    { canAskAgain: true, expected: 'prompt' },
    { canAskAgain: false, expected: 'settings' },
  ])('clears a revoked token and returns $expected', async ({ canAskAgain, expected }) => {
    mocks.getPermissionsAsync.mockResolvedValue({ ...granted, status: 'denied', granted: false, canAskAgain });
    expect(await refreshNotificationRegistration()).toBe(expected);
    expect(mocks.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(writes()).toEqual([null]);
  });

  it('preserves iOS provisional authorization and the supplied rotated token', async () => {
    mocks.platform = 'ios';
    mocks.getPermissionsAsync.mockResolvedValue({ ...granted, granted: false, ios: { status: 3 } });
    const rotated = { type: 'ios', data: 'synthetic-apns-token' } as const;
    expect(await registerCurrentNotificationState(rotated)).toBe('enabled');
    expect(mocks.setNotificationChannelAsync).not.toHaveBeenCalled();
    expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'expo-project', devicePushToken: rotated });
  });

  it('keeps the iOS permission options without creating an Android channel', async () => {
    mocks.platform = 'ios';
    expect(await refreshNotificationRegistration(true)).toBe('enabled');
    expect(mocks.requestPermissionsAsync).toHaveBeenCalledWith({
      ios: { allowAlert: true, allowBadge: false, allowSound: true },
    });
    expect(mocks.setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  it('does not fetch native tokens on an iOS simulator', async () => {
    mocks.platform = 'ios';
    mocks.isDevice = false;
    expect(await refreshNotificationRegistration()).toBe('unavailable');
    expect(mocks.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(writes()).toEqual([null]);
  });

  it('allows an Android emulator to register through its Google Play services', async () => {
    mocks.isDevice = false;
    expect(await refreshNotificationRegistration()).toBe('enabled');
    expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce();
    expect(writes()).toEqual(['ExpoPushToken[synthetic]']);
  });

  it('cannot restore an old token after a newer permission revocation', async () => {
    const token = deferred<{ data: string }>();
    mocks.getExpoPushTokenAsync.mockReturnValueOnce(token.promise);
    const older = registerCurrentNotificationState();
    await vi.waitFor(() => expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce());
    mocks.getPermissionsAsync.mockResolvedValue({ ...granted, granted: false, canAskAgain: false });
    expect(await refreshNotificationRegistration()).toBe('settings');
    token.resolve({ data: 'ExpoPushToken[older]' });
    expect(await older).toBe('settings');
    expect(writes()).toEqual([null]);
  });

  it('rechecks permission after token acquisition without needing another caller', async () => {
    mocks.getPermissionsAsync.mockResolvedValueOnce(granted)
      .mockResolvedValueOnce({ ...granted, granted: false, canAskAgain: false });
    expect(await refreshNotificationRegistration()).toBe('settings');
    expect(writes()).toEqual([null]);
  });

  it('orders a revocation after a PUT that already entered the network', async () => {
    const put = deferred<void>();
    mocks.apiRequest.mockReturnValueOnce(put.promise);
    const older = registerCurrentNotificationState();
    await vi.waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledOnce());
    mocks.getPermissionsAsync.mockResolvedValue({ ...granted, granted: false, canAskAgain: false });
    const revocation = refreshNotificationRegistration();
    await vi.waitFor(() => expect(mocks.getPermissionsAsync).toHaveBeenCalledTimes(3));
    expect(writes()).toEqual(['ExpoPushToken[synthetic]']);
    put.resolve();
    expect(await revocation).toBe('settings');
    expect(await older).toBe('settings');
    expect(writes()).toEqual(['ExpoPushToken[synthetic]', null]);
  });

  it('fences pending token work across sign-out and a new sign-in', async () => {
    const token = deferred<{ data: string }>();
    mocks.getExpoPushTokenAsync.mockReturnValueOnce(token.promise);
    const older = registerCurrentNotificationState();
    await vi.waitFor(() => expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce());
    await devices.suspendMobileDeviceRegistration();
    await devices.revokeMobileInstallation();
    actors.bindActorScope({ userId: 'driver-b', orgId: 'company-b' });
    devices.resumeMobileDeviceRegistration();
    expect(await refreshNotificationRegistration()).toBe('enabled');
    token.resolve({ data: 'ExpoPushToken[departed-driver]' });
    expect(await older).toBe('unavailable');
    expect(writes()).toEqual(['ExpoPushToken[synthetic]']);
    expect(mocks.apiRequest.mock.calls[0][2].method).toBe('DELETE');
  });

  it('refuses an old actor callback after the account changes', async () => {
    actors.bindActorScope({ userId: 'driver-b', orgId: 'company-b' });
    expect(await refreshNotificationRegistration(false, { userId: 'driver-a', orgId: 'company-a' })).toBe('unavailable');
    expect(mocks.getPermissionsAsync).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it('fences pending token work when only the organization changes', async () => {
    const token = deferred<{ data: string }>();
    mocks.getExpoPushTokenAsync.mockReturnValueOnce(token.promise);
    const older = registerCurrentNotificationState();
    await vi.waitFor(() => expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce());
    actors.bindActorScope({ userId: 'driver-a', orgId: 'company-b' });
    token.resolve({ data: 'ExpoPushToken[old-workspace]' });
    expect(await older).toBe('unavailable');
    expect(writes()).toEqual([]);
  });

  it('does not offer a network retry for an account refusal', async () => {
    const { ApiRequestError } = await import('./api-error');
    mocks.apiRequest.mockRejectedValueOnce(new ApiRequestError(403, 'Forbidden'));
    expect(await refreshNotificationRegistration()).toBe('support-required');
  });

  it.each([429, 503])('allows recovery from temporary API status %s', async (status) => {
    const { ApiRequestError } = await import('./api-error');
    mocks.apiRequest.mockRejectedValueOnce(new ApiRequestError(status, 'Temporary failure'));
    expect(await refreshNotificationRegistration()).toBe('retry');
    expect(await refreshNotificationRegistration()).toBe('enabled');
  });

  it('releases a never-settling SDK token request after twenty seconds', async () => {
    vi.useFakeTimers();
    mocks.getExpoPushTokenAsync.mockReturnValueOnce(new Promise(() => undefined));
    const registration = refreshNotificationRegistration();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.getExpoPushTokenAsync).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await registration).toBe('retry');
    expect(writes()).toEqual([]);
  });

  it('ignores a token arriving after its request deadline and allows a fresh attempt', async () => {
    vi.useFakeTimers();
    const token = deferred<{ data: string }>();
    mocks.getExpoPushTokenAsync.mockReturnValueOnce(token.promise);
    const registration = refreshNotificationRegistration();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await registration).toBe('retry');
    token.resolve({ data: 'ExpoPushToken[late]' });
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual([]);
    expect(await refreshNotificationRegistration()).toBe('enabled');
    expect(writes()).toEqual(['ExpoPushToken[synthetic]']);
  });
});
