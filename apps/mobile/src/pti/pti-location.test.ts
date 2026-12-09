import { capturePtiLocation } from './pti-location';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const location = vi.hoisted(() => ({ permission: vi.fn(), current: vi.fn() }));
vi.mock('expo-location', () => ({ requestForegroundPermissionsAsync: location.permission, getCurrentPositionAsync: location.current, Accuracy: { High: 4 } }));
vi.mock('./pti-store', () => ({ mutateStore: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
describe('fresh PTI signing location', () => {
  it('requests permission and a current fix with explicit accuracy and capture time', async () => {
    location.permission.mockResolvedValue({ granted: true });
    const timestamp = Date.now();
    location.current.mockResolvedValue({ timestamp, coords: { latitude: 40, longitude: -73, accuracy: 20 } });
    expect(await capturePtiLocation()).toEqual({ lat: 40, lng: -73, evidence: { status: 'captured', capturedAt: new Date(timestamp).toISOString(), accuracy: 20 } });
    expect(location.current).toHaveBeenCalledWith({ accuracy: 4 });
  });
  it('records denial without inventing coordinates or calling GPS', async () => {
    location.permission.mockResolvedValue({ granted: false });
    expect(await capturePtiLocation()).toEqual({ lat: null, lng: null, evidence: { status: 'denied', capturedAt: null, accuracy: null } });
    expect(location.current).not.toHaveBeenCalled();
  });
  it('preserves inaccurate device evidence without calling it a qualified geostamp', async () => {
    location.permission.mockResolvedValue({ granted: true });
    location.current.mockResolvedValue({ timestamp: Date.now(), coords: { latitude: 40, longitude: -73, accuracy: 1000 } });
    expect(await capturePtiLocation()).toMatchObject({ lat: 40, evidence: { status: 'inaccurate', accuracy: 1000 } });
  });
  it('records a failed acquisition visibly', async () => {
    location.permission.mockResolvedValue({ granted: true });
    location.current.mockRejectedValue(new Error('GPS unavailable'));
    expect(await capturePtiLocation()).toMatchObject({ evidence: { status: 'unavailable' } });
  });
});
