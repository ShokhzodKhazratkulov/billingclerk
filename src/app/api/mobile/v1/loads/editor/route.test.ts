import { NextRequest, NextResponse } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(), withOrg: vi.fn(), findLoad: vi.fn(), findCustomers: vi.fn(), captureError: vi.fn(),
}));
vi.mock('@/lib/require-auth', () => ({ requireOrgSession: mocks.session }));
vi.mock('@/lib/with-org', () => ({ withOrg: mocks.withOrg }));
vi.mock('@/lib/observe', () => ({ captureError: mocks.captureError }));
import { GET } from './route';

const load = {
  id: 'load-1', loadNumber: 'REF-1', status: 'Pending', customerName: 'Broker',
  origin: 'Newark', destination: 'Richmond', originAddress: null, destinationAddress: null,
  pickupDate: new Date('2026-09-12T00:00:00.000Z'), deliveryDate: null, promisedDeliveryDate: null,
  distanceMiles: null, paymentTerms: 'Net 30', paymentMethod: 'BILL', collectionAmountCents: null,
  collectionPayer: null, collectionInstrument: null, specialInstructions: null, additionalNotes: null,
  driverId: null, driver: null, financials: { grossRate: 125050, driverPay: 100000 }, assignedVehicles: [],
};

function request(query = '') {
  return new NextRequest(`https://example.test/api/mobile/v1/loads/editor${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ userId: 'user-1', email: 'ops@example.test', orgId: 'org-1', role: 'dispatcher' });
  mocks.findLoad.mockResolvedValue(load);
  mocks.findCustomers.mockResolvedValue([{ id: 'customer-1', name: 'Broker' }]);
  mocks.withOrg.mockImplementation((_orgId, callback) => callback({ load: { findFirst: mocks.findLoad }, customer: { findMany: mocks.findCustomers } }));
});

describe('GET /api/mobile/v1/loads/editor', () => {
  it.each(['owner', 'admin', 'dispatcher', 'accountant'])('allows TMS edit role %s', async (role) => {
    mocks.session.mockResolvedValue({ userId: 'user-1', orgId: 'org-1', role });
    const response = await GET(request('?id=load-1'));
    expect(response.status).toBe(200);
    expect(mocks.withOrg).toHaveBeenCalledWith('org-1', expect.any(Function));
  });

  it.each(['driver', 'readonly', 'unrecognized'])('blocks role %s before any tenant read', async (role) => {
    mocks.session.mockResolvedValue({ userId: 'user-1', orgId: 'org-1', role });
    expect((await GET(request('?id=load-1'))).status).toBe(403);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it('preserves authentication failures', async () => {
    mocks.session.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }));
    expect((await GET(request())).status).toBe(401);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it('scopes exact reference lookup without active-list or Trip filters', async () => {
    const response = await GET(request('?loadNumber=%20REF-1%20'));
    expect(response.status).toBe(200);
    expect(mocks.findLoad).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'org-1', loadNumber: 'REF-1' } }));
    const result = await response.json();
    expect(result.load.pickupDate).toBe('2026-09-12');
    expect(result.load.financials).toEqual({ grossRateCents: 125050, driverPayCents: 100000 });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('returns only bounded customer names and IDs through the projection', async () => {
    const response = await GET(request('?customerQuery=Broker'));
    expect(response.status).toBe(200);
    expect(mocks.findLoad).not.toHaveBeenCalled();
    expect(mocks.findCustomers).toHaveBeenCalledWith({
      where: { orgId: 'org-1', name: { contains: 'Broker', mode: 'insensitive' } },
      select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 50,
    });
  });

  it('preserves absent financials and distinguishes absent ID from unused reference', async () => {
    mocks.findLoad.mockResolvedValueOnce({ ...load, financials: null }).mockResolvedValue(null);
    expect((await (await GET(request('?id=load-1'))).json()).load.financials).toBeNull();
    expect((await GET(request('?id=foreign-load'))).status).toBe(404);
    expect(mocks.findLoad).toHaveBeenLastCalledWith(expect.objectContaining({ where: { orgId: 'org-1', id: 'foreign-load' } }));
    const missingReference = await GET(request('?loadNumber=UNUSED'));
    expect(missingReference.status).toBe(200);
    expect((await missingReference.json()).load).toBeNull();
  });

  it.each(['?id=a&loadNumber=b', '?id=', '?unknown=x', `?customerQuery=${'a'.repeat(301)}`])('rejects invalid query %s', async (query) => {
    expect((await GET(request(query))).status).toBe(400);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it('surfaces database errors without returning stale or fabricated editor data', async () => {
    mocks.findCustomers.mockRejectedValueOnce(new Error('database unavailable'));
    expect((await GET(request())).status).toBe(500);
    expect(mocks.captureError).toHaveBeenCalled();
  });
});
