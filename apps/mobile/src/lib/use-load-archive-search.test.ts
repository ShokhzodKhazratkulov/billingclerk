import { describe, expect, it, vi } from 'vitest';
import { searchArchiveLoads } from './use-load-archive-search';
import type { MobileLoad } from '@/domain/types';

const mockApiRequestWithDeadline = vi.fn();

vi.mock('./api', () => ({
  apiRequestWithDeadline: (...args: unknown[]) => mockApiRequestWithDeadline(...args),
}));

const mockLoad = (id: string, loadNumber: string): MobileLoad => ({
  id,
  loadNumber,
  status: 'Delivered',
  origin: 'Newark, NJ',
  destination: 'Richmond, VA',
  originAddress: null,
  destinationAddress: null,
  originContact: null,
  destinationContact: null,
  originLat: null,
  originLng: null,
  destLat: null,
  destLng: null,
  pickupDate: null,
  deliveryDate: null,
  promisedDeliveryDate: null,
  vehicleInfo: '2024 Honda Civic',
  vehicleColor: null,
  vehicleType: null,
  vin: null,
  vinLast6: null,
  vehicles: [],
  customerName: 'Broker Corp',
  pickupNotes: null,
  deliveryNotes: null,
  specialInstructions: null,
  delayReason: null,
  driver: null,
  isCod: false,
  driverPayCents: null,
  codAmountCents: null,
  grossRateCents: null,
  invoiceStatus: null,
  dueDate: null,
  paidAmountCents: null,
  loadExceptions: [],
  inspection: null,
  inspections: [],
  workflow: {
    state: 'Completed',
    vehicleId: null,
    nextActionLabel: null,
    nextCommand: null,
    completedSteps: 6,
    totalSteps: 6,
  },
});

describe('searchArchiveLoads', () => {
  it('returns empty array if query is shorter than 2 characters without hitting network', async () => {
    const results = await searchArchiveLoads('a', []);
    expect(results).toEqual([]);
    expect(mockApiRequestWithDeadline).not.toHaveBeenCalled();
  });

  it('filters out loads that are already present in the local cache', async () => {
    const localLoad = mockLoad('local-1', '00401111');
    const archiveLoad = mockLoad('archive-2', '00402222');

    mockApiRequestWithDeadline.mockResolvedValueOnce({
      loads: [localLoad, archiveLoad],
    });

    const results = await searchArchiveLoads('0040', [localLoad]);
    expect(mockApiRequestWithDeadline).toHaveBeenCalledWith(
      '/api/mobile/v1/loads?q=0040',
      expect.anything()
    );
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('archive-2');
  });
});
