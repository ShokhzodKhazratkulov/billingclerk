import { beforeEach, describe, expect, it, vi } from "vitest";

type CandidateRow = {
  id: string;
  createdAt: Date;
  watchExpiresAt: Date | null;
  lastErrorAt: Date | null;
  historyId?: string | null;
  lastSyncAt?: Date | null;
};

type ConnectionFindArgs = {
  take?: number;
  where?: { OR?: unknown };
};

const mocks = vi.hoisted(() => ({
  organizations: [] as { id: string }[],
  renewalByOrg: new Map<string, CandidateRow[]>(),
  catchUpByOrg: new Map<string, CandidateRow[]>(),
  cursors: new Map<string, string>(),
  organizationFindMany: vi.fn(),
  appConfigFindUnique: vi.fn(),
  appConfigUpsert: vi.fn(),
  connectionFindMany: vi.fn(),
  connectionUpdateMany: vi.fn(),
  startWatch: vi.fn(),
  readCurrentHistoryId: vi.fn(),
  processCatchUp: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  default: {
    organization: { findMany: mocks.organizationFindMany },
    appConfig: {
      findUnique: mocks.appConfigFindUnique,
      upsert: mocks.appConfigUpsert,
    },
  },
}));
vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: {
        findMany: (args: ConnectionFindArgs) => Promise<CandidateRow[]>;
        updateMany: typeof mocks.connectionUpdateMany;
      };
    }) => unknown
  ) =>
    run({
      gmailConnection: {
        findMany: async (args: ConnectionFindArgs) => {
          mocks.connectionFindMany(orgId, args);
          const source = args.where?.OR
            ? mocks.renewalByOrg
            : mocks.catchUpByOrg;
          return (source.get(orgId) ?? []).slice(0, args.take);
        },
        updateMany: mocks.connectionUpdateMany,
      },
    }),
}));
vi.mock("@/lib/gmail/watch", () => ({
  startGmailWatch: mocks.startWatch,
  readCurrentGmailHistoryId: mocks.readCurrentHistoryId,
}));
vi.mock("@/lib/gmail/push", () => ({
  processGmailHistoryCatchUp: mocks.processCatchUp,
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import {
  GMAIL_WATCH_RENEWAL_DEADLINE_HEADROOM_MS,
  GMAIL_WATCH_RENEWAL_EXECUTION_BUDGET_MS,
  runGmailWatchRenewalSweep,
} from "@/lib/gmail/watch-renewal";

const RENEWAL_CURSOR_KEY = "cron:gmail-watch-renewal:org-cursor";
const CATCH_UP_CURSOR_KEY = "cron:gmail-history-catchup:org-cursor";
const fixedNow = new Date("2026-07-19T12:00:00.000Z");

function organizationId(index: number): string {
  return `org-${String(index).padStart(3, "0")}`;
}

function candidate(index: number): CandidateRow {
  return {
    id: `conn-${String(index).padStart(3, "0")}`,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    watchExpiresAt: null,
    lastErrorAt: null,
    historyId: "100",
    lastSyncAt: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organizations = [];
  mocks.renewalByOrg.clear();
  mocks.catchUpByOrg.clear();
  mocks.cursors.clear();
  mocks.organizationFindMany.mockImplementation(
    async (args: {
      where?: { id?: { gt?: string } };
      take: number;
    }) => {
      const afterId = args.where?.id?.gt;
      return mocks.organizations
        .filter(({ id }) => !afterId || id > afterId)
        .slice(0, args.take);
    }
  );
  mocks.appConfigFindUnique.mockImplementation(
    async (args: { where: { key: string } }) => {
      const value = mocks.cursors.get(args.where.key);
      return value ? { value } : null;
    }
  );
  mocks.appConfigUpsert.mockImplementation(
    async (args: {
      where: { key: string };
      update: { value: string };
    }) => {
      mocks.cursors.set(args.where.key, args.update.value);
      return { id: "cursor-row" };
    }
  );
  mocks.connectionUpdateMany.mockResolvedValue({ count: 1 });
  mocks.readCurrentHistoryId.mockResolvedValue("101");
});

describe("Gmail maintenance deadline fairness", () => {
  it("bounds tenant discovery and resumes after the last safely scanned tenant", async () => {
    let clockMs = 0;
    mocks.organizations = Array.from({ length: 8 }, (_, index) => ({
      id: organizationId(index),
    }));
    for (let index = 0; index < mocks.organizations.length; index += 1) {
      mocks.renewalByOrg.set(organizationId(index), [candidate(index)]);
    }
    mocks.connectionFindMany.mockImplementation(() => {
      clockMs += 10_000;
    });
    mocks.startWatch.mockResolvedValue({
      historyId: "101",
      expiresAt: new Date("2026-07-25T00:00:00.000Z"),
    });

    const first = await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 8,
      catchUpLimit: 0,
      clock: () => clockMs,
    });

    expect(first.results.map(({ orgId }) => orgId)).toEqual([
      organizationId(0),
      organizationId(1),
      organizationId(2),
    ]);
    expect(first.summary.deadlineReached).toBe(true);
    expect(mocks.cursors.get(RENEWAL_CURSOR_KEY)).toBe(organizationId(2));

    const callsBeforeSecondRun = mocks.startWatch.mock.calls.length;
    await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 8,
      catchUpLimit: 0,
      clock: () => clockMs,
    });

    expect(
      mocks.startWatch.mock.calls
        .slice(callsBeforeSecondRun)
        .map(([orgId]) => orgId)
    ).toEqual([
      organizationId(3),
      organizationId(4),
      organizationId(5),
    ]);
  });

  it("checkpoints every completed renewal batch and reaches later tenants on the next invocation", async () => {
    let clockMs = 0;
    mocks.organizations = Array.from({ length: 30 }, (_, index) => ({
      id: organizationId(index),
    }));
    for (let index = 0; index < mocks.organizations.length; index += 1) {
      mocks.renewalByOrg.set(organizationId(index), [candidate(index)]);
    }
    mocks.startWatch.mockImplementation(async () => {
      // Ten concurrent calls consume 125 seconds of the injected budget. Two
      // batches complete; a third must not be scheduled after 250 seconds.
      clockMs += 12_500;
      return {
        historyId: "101",
        expiresAt: new Date("2026-07-25T00:00:00.000Z"),
      };
    });

    const first = await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 30,
      catchUpLimit: 0,
      clock: () => clockMs,
    });

    expect(first.results).toHaveLength(20);
    expect(first.summary.deadlineReached).toBe(true);
    expect(
      mocks.appConfigUpsert.mock.calls
        .filter(([args]) => args.where.key === RENEWAL_CURSOR_KEY)
        .map(([args]) => args.update.value)
    ).toEqual([organizationId(9), organizationId(19)]);
    expect(mocks.cursors.get(RENEWAL_CURSOR_KEY)).toBe(organizationId(19));

    const callsBeforeSecondRun = mocks.startWatch.mock.calls.length;
    await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 30,
      catchUpLimit: 0,
      clock: () => clockMs,
    });

    expect(
      mocks.startWatch.mock.calls
        .slice(callsBeforeSecondRun, callsBeforeSecondRun + 10)
        .map(([orgId]) => orgId)
    ).toEqual(
      Array.from({ length: 10 }, (_, index) => organizationId(index + 20))
    );
  });

  it("checkpoints completed catch-up batches and rotates past them across invocations", async () => {
    let clockMs = 0;
    mocks.organizations = Array.from({ length: 15 }, (_, index) => ({
      id: organizationId(index),
    }));
    for (let index = 0; index < mocks.organizations.length; index += 1) {
      mocks.catchUpByOrg.set(organizationId(index), [candidate(index)]);
    }
    mocks.processCatchUp.mockImplementation(async () => {
      // Five concurrent catch-ups consume 125 seconds of the fake clock.
      clockMs += 25_000;
      return {
        status: "noop",
        refs: 0,
        classified: 0,
        review: 0,
        skipped: 0,
        failed: 0,
      };
    });

    const first = await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 0,
      catchUpLimit: 15,
      clock: () => clockMs,
    });

    expect(first.catchUps).toHaveLength(10);
    expect(first.summary.deadlineReached).toBe(true);
    expect(
      mocks.appConfigUpsert.mock.calls
        .filter(([args]) => args.where.key === CATCH_UP_CURSOR_KEY)
        .map(([args]) => args.update.value)
    ).toEqual([organizationId(4), organizationId(9)]);
    expect(mocks.cursors.get(CATCH_UP_CURSOR_KEY)).toBe(organizationId(9));

    const callsBeforeSecondRun = mocks.processCatchUp.mock.calls.length;
    await runGmailWatchRenewalSweep({
      now: fixedNow,
      limit: 0,
      catchUpLimit: 15,
      clock: () => clockMs,
    });

    expect(
      mocks.processCatchUp.mock.calls
        .slice(callsBeforeSecondRun, callsBeforeSecondRun + 5)
        .map(([connection]) => connection.orgId)
    ).toEqual(
      Array.from({ length: 5 }, (_, index) => organizationId(index + 10))
    );
  });

  it("keeps a conservative minute of platform headroom", () => {
    expect(GMAIL_WATCH_RENEWAL_EXECUTION_BUDGET_MS).toBe(240_000);
    expect(GMAIL_WATCH_RENEWAL_DEADLINE_HEADROOM_MS).toBeGreaterThanOrEqual(
      60_000
    );
    expect(
      GMAIL_WATCH_RENEWAL_EXECUTION_BUDGET_MS +
        GMAIL_WATCH_RENEWAL_DEADLINE_HEADROOM_MS
    ).toBeLessThanOrEqual(300_000);
  });
});
