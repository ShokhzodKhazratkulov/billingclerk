import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireMobileContext = vi.fn();
const submitStopExperienceFeedback = vi.fn();
const withOrg = vi.fn();

vi.mock('@/lib/mobile/context', () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock('@/lib/mobile/stop-feedback', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/mobile/stop-feedback')
  >('@/lib/mobile/stop-feedback');
  return {
    ...actual,
    submitStopExperienceFeedback: (...args: unknown[]) =>
      submitStopExperienceFeedback(...args),
  };
});
vi.mock('@/lib/with-org', () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock('@/lib/observe', () => ({ captureError: vi.fn() }));
vi.mock('@/lib/client-ip', () => ({ clientIp: () => '127.0.0.1' }));

import { NextRequest } from 'next/server';
import { POST } from './route';

const actor = {
  userId: 'user-1',
  email: 'driver@example.com',
  orgId: 'org-1',
  role: 'driver',
  driverId: 'driver-1',
};

function request(overrides: Record<string, unknown> = {}) {
  return new NextRequest(
    'https://example.com/api/mobile/v1/loads/load-1/feedback',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inspectionId: 'inspection-1',
        phase: 'Pickup',
        answer: 'Yes',
        notes: 'Easy access',
        clientMutationId: 'ios-feedback-1',
        ...overrides,
      }),
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(actor);
  withOrg.mockImplementation((_orgId, callback) => callback({ tx: true }));
  submitStopExperienceFeedback.mockResolvedValue({
    ok: true,
    feedbackId: 'feedback-1',
    replayed: false,
  });
});

describe('POST /api/mobile/v1/loads/[id]/feedback', () => {
  it('rejects office roles before touching the tenant transaction', async () => {
    requireMobileContext.mockResolvedValue({
      ...actor,
      role: 'dispatcher',
      driverId: null,
    });
    const response = await POST(request(), {
      params: Promise.resolve({ id: 'load-1' }),
    });
    expect(response.status).toBe(403);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it('rejects notes over the explicit operational-data limit', async () => {
    const response = await POST(request({ notes: 'x'.repeat(1001) }), {
      params: Promise.resolve({ id: 'load-1' }),
    });
    expect(response.status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it('submits assigned-driver feedback inside the tenant transaction', async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ id: 'load-1' }),
    });
    expect(response.status).toBe(200);
    expect(withOrg).toHaveBeenCalledWith('org-1', expect.any(Function));
    expect(submitStopExperienceFeedback).toHaveBeenCalledWith(
      actor,
      'load-1',
      expect.objectContaining({
        phase: 'Pickup',
        answer: 'Yes',
        clientMutationId: 'ios-feedback-1',
      }),
      expect.objectContaining({ ip: '127.0.0.1' }),
      { tx: true }
    );
  });

  it('surfaces unsigned phase conflicts without fabricating success', async () => {
    submitStopExperienceFeedback.mockResolvedValue({
      ok: false,
      reason: 'inspection_unsigned',
    });
    const response = await POST(request(), {
      params: Promise.resolve({ id: 'load-1' }),
    });
    expect(response.status).toBe(409);
  });
});
