import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  latestSettlementResponseSchema,
  type LatestSettlementStatement,
} from './schemas';
import {
  fetchLatestSettlement,
  latestSettlementQueryKey,
} from './settlements';

const { apiRequest } = vi.hoisted(() => ({
  apiRequest: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

function response(): { statement: LatestSettlementStatement } {
  return {
    statement: {
      id: 'settlement-1',
      status: 'Finalized',
      meta: {
        statementNumber: 4,
        payrollId: '2026-30',
        workPeriodLabel: 'Jul 20, 2026 – Jul 26, 2026',
        totalTrips: 1,
        totalMiles: 325,
        milesCoverageLabel: '1 of 1 loads carries miles',
      },
      moneySummary: {
        carryAware: false,
        loadGrossCents: 100_000,
        earningCents: 70_000,
        recurringCents: 2_500,
        deductionsCents: 5_000,
        codCollectedCents: 0,
        netPayCents: 62_500,
        previousBalanceCents: 0,
        closingBalanceCents: 0,
        payoutCents: 62_500,
      },
      trips: [
        {
          loadId: 'load-1',
          loadNumber: 'BC-101',
          origin: 'Allentown, PA',
          destination: 'Richmond, VA',
          pickupDate: null,
          deliveryDate: null,
          netCents: 70_000,
        },
      ],
      tripRows: [
        {
          tripId: 'trip-1',
          tripNumber: 'T-2041',
          completedAt: '2026-07-26T18:00:00.000Z',
          grossCents: 250_625,
          driverEarningCents: 70_175,
          contributionCents: 180_450,
          payBasisLabel: '28% of Trip gross',
          pickupCount: 6,
          deliveryCount: 5,
          brokerCount: 3,
          loads: [
            { loadId: 'load-2', loadNumber: 'L-1001', customerName: 'ACV' },
          ],
        },
      ],
      deductions: [],
      recurring: [],
      codCollected: [],
      codPolicyLabel: 'Off',
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('native latest settlement contract', () => {
  it('uses an authentication-scoped query key and the driver-only endpoint', async () => {
    apiRequest.mockResolvedValue(response());

    await expect(fetchLatestSettlement()).resolves.toEqual(response());
    expect(latestSettlementQueryKey('session-1')).toEqual([
      'mobile-settlement-latest',
      'session-1',
    ]);
    expect(apiRequest).toHaveBeenCalledWith(
      '/api/mobile/v1/settlements/latest',
      latestSettlementResponseSchema
    );
  });

  it('accepts a successful no-statement response', () => {
    expect(latestSettlementResponseSchema.parse({ statement: null })).toEqual({
      statement: null,
    });
  });

  it('rejects fractional cents and negative deduction magnitudes', () => {
    const fractional = structuredClone(response());
    fractional.statement.moneySummary.payoutCents = 62_500.5;
    expect(() => latestSettlementResponseSchema.parse(fractional)).toThrow();

    const negative = structuredClone(response());
    negative.statement.deductions = [
      {
        label: 'Advance',
        thisStatementCents: -500,
        typeLabel: null,
        date: null,
        splitLabel: null,
      },
    ];
    expect(() => latestSettlementResponseSchema.parse(negative)).toThrow();
  });
});
