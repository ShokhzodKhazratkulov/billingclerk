import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  due: [] as Array<{
    id: string;
    tripId: string;
    version: number;
    cadenceMinutes: number;
  }>,
  findDue: vi.fn(),
  claim: vi.fn(),
  expire: vi.fn(),
  run: vi.fn(),
  selectOrgPage: vi.fn(),
  writeCursor: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/inbox/tick-cursor", () => ({
  selectOrgPage: mocks.selectOrgPage,
  writeCursor: mocks.writeCursor,
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (_orgId: string, work: (tx: object) => unknown) => work({}),
}));
vi.mock("./opportunity-watch-schedule", () => ({
  TRIP_OPPORTUNITY_WATCH_DUE_LIMIT: 10,
  findDueTripOpportunityWatchesTx: mocks.findDue,
  claimTripOpportunityWatchTx: mocks.claim,
  expireTripOpportunityAlertsTx: mocks.expire,
}));
vi.mock("./opportunity-watch-runner", () => ({
  TRIP_OPPORTUNITY_WATCH_LEASE_TTL_MS: 90_000,
  runClaimedTripOpportunityWatch: mocks.run,
}));

import {
  runTripOpportunityWatchSweep,
  TRIP_OPPORTUNITY_SWEEP_CONCURRENCY,
} from "./opportunity-watch-sweep";

const now = new Date("2026-08-23T12:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.due = Array.from({ length: 12 }, (_, index) => ({
    id: `watch-${String(index + 1).padStart(2, "0")}`,
    tripId: `trip-${index + 1}`,
    version: 1,
    cadenceMinutes: 15,
  }));
  mocks.selectOrgPage.mockResolvedValue({
    orgIds: ["org-a"],
    reachedEnd: true,
  });
  mocks.expire.mockResolvedValue(0);
  mocks.findDue.mockImplementation(
    (_tx: object, _orgId: string, _at: Date, limit: number) =>
      Promise.resolve(mocks.due.slice(0, limit))
  );
  mocks.claim.mockImplementation(
    (_tx: object, input: { watchId: string }) => {
      const exists = mocks.due.some(({ id }) => id === input.watchId);
      if (exists) mocks.due = mocks.due.filter(({ id }) => id !== input.watchId);
      return Promise.resolve(exists);
    }
  );
  mocks.run.mockImplementation((input: { watchId: string; tripId: string }) =>
    Promise.resolve({
      watchId: input.watchId,
      tripId: input.tripId,
      resultCode: "no_match",
      alertCount: 0,
      providerRequestCount: 1,
      settled: true,
    })
  );
});

describe("Trip opportunity watch bounded cadence fan-out", () => {
  it("drains ten due watches, then the remainder on the successive tick", async () => {
    const options = {
      onlyOrgId: "org-a",
      maxOrgs: 1,
      maxWatches: 10,
      budgetMs: 90_000,
      clock: () => now.getTime(),
      leaseOwner: "tick-worker",
    };
    const first = await runTripOpportunityWatchSweep(now, options);
    const second = await runTripOpportunityWatchSweep(
      new Date(now.getTime() + 10 * 60_000),
      options
    );

    expect(TRIP_OPPORTUNITY_SWEEP_CONCURRENCY).toBe(5);
    expect(first).toMatchObject({ due: 10, claimed: 10, noMatch: 10 });
    expect(second).toMatchObject({ due: 2, claimed: 2, noMatch: 2 });
    expect(mocks.run).toHaveBeenCalledTimes(12);
    expect(new Set(mocks.run.mock.calls.map(([input]) => input.watchId)).size).toBe(12);
    expect(mocks.findDue.mock.calls.map((call) => call[3])).toEqual([10, 10]);
    expect(mocks.due).toEqual([]);
  });
});
