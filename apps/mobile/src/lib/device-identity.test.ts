import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mobileDeviceMetadata } from './device-identity';

const mocks = vi.hoisted(() => ({
  platform: 'android',
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
}));

vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: mocks.getItemAsync,
  setItemAsync: mocks.setItemAsync,
}));
vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.platform; } } }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.platform = 'android';
  mocks.getItemAsync.mockResolvedValue(null);
  mocks.setItemAsync.mockResolvedValue(undefined);
});

describe('mobile device platform and durable identity', () => {
  it.each(['android', 'ios'])('creates a new %s installation with the actual platform', async (platform) => {
    mocks.platform = platform;
    const metadata = await mobileDeviceMetadata();
    expect(metadata).toEqual({
      id: expect.stringMatching(new RegExp(`^${platform}-`)),
      platform,
      appVersion: '1.0.0',
    });
    expect(mocks.setItemAsync).toHaveBeenCalledWith('billingclerk.mobile.device-id.v1', metadata.id);
  });

  it.each(['android', 'ios'])('preserves an existing installation ID on %s', async (platform) => {
    mocks.platform = platform;
    // Android IDs created before the fix also started with ios. Keeping that
    // identity preserves installation registration and durable command keys.
    mocks.getItemAsync.mockResolvedValue('ios-existing-installation');
    expect(await mobileDeviceMetadata()).toEqual({
      id: 'ios-existing-installation',
      platform,
      appVersion: '1.0.0',
    });
    expect(mocks.getItemAsync).toHaveBeenCalledWith('billingclerk.mobile.device-id.v1');
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
  });

  it('rejects unsupported runtimes instead of labeling them iOS', async () => {
    mocks.platform = 'web';
    await expect(mobileDeviceMetadata()).rejects.toThrow('requires iOS or Android');
    expect(mocks.getItemAsync).not.toHaveBeenCalled();
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
  });
});
