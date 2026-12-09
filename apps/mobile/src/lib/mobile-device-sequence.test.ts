import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  value: null as string | null,
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: store.getItemAsync,
  setItemAsync: store.setItemAsync,
}));

let nextSequence: typeof import('./mobile-device-sequence').nextMobileDeviceRegistrationSequence;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  store.value = null;
  store.getItemAsync.mockImplementation(async () => store.value);
  store.setItemAsync.mockImplementation(async (_key: string, value: string) => { store.value = value; });
  ({ nextMobileDeviceRegistrationSequence: nextSequence } = await import('./mobile-device-sequence'));
});

describe('durable installation registration sequence', () => {
  it('persists the first sequence before returning it', async () => {
    let persist: (() => void) | undefined;
    store.setItemAsync.mockImplementationOnce((_key: string, value: string) => new Promise<void>((resolve) => {
      persist = () => { store.value = value; resolve(); };
    }));
    let settled = false;
    const allocation = nextSequence().then((value) => { settled = true; return value; });
    await vi.waitFor(() => expect(store.setItemAsync).toHaveBeenCalledOnce());
    expect(settled).toBe(false);
    persist?.();
    expect(await allocation).toBe(1);
    expect(store.value).toBe('1');
  });

  it('serializes concurrent allocation and survives a fresh module instance', async () => {
    expect(await Promise.all([nextSequence(), nextSequence(), nextSequence()])).toEqual([1, 2, 3]);
    expect(store.value).toBe('3');
    vi.resetModules();
    const reloaded = await import('./mobile-device-sequence');
    expect(await reloaded.nextMobileDeviceRegistrationSequence()).toBe(4);
    expect(store.setItemAsync.mock.calls.map((call) => call[1])).toEqual(['1', '2', '3', '4']);
  });

  it.each(['', '0', '-1', '1.5', '01', ' 1', '1 ', 'NaN', 'Infinity', '2147483648', '9007199254740992'])(
    'refuses corrupt stored value %j without overwriting it', async (stored) => {
      store.value = stored;
      await expect(nextSequence()).rejects.toThrow('invalid');
      expect(store.setItemAsync).not.toHaveBeenCalled();
      expect(store.value).toBe(stored);
    }
  );

  it('uses the final positive Int once, then refuses exhaustion', async () => {
    store.value = '2147483646';
    expect(await nextSequence()).toBe(2_147_483_647);
    await expect(nextSequence()).rejects.toThrow('exhausted');
    expect(store.setItemAsync).toHaveBeenCalledOnce();
  });

  it('fails closed on reads and writes without poisoning later allocations', async () => {
    store.getItemAsync.mockRejectedValueOnce(new Error('SecureStore unavailable'));
    await expect(nextSequence()).rejects.toThrow('SecureStore unavailable');
    expect(store.setItemAsync).not.toHaveBeenCalled();
    store.setItemAsync.mockRejectedValueOnce(new Error('Persistence refused'));
    await expect(nextSequence()).rejects.toThrow('Persistence refused');
    expect(store.value).toBeNull();
    expect(await nextSequence()).toBe(1);
  });
});
