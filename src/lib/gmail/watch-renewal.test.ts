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
  byOrg: new Map<string, CandidateRow[]>(),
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
  captureError: vi.fn(),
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
            ? mocks.byOrg
            : mocks.catchUpByOrg;
          return (source.get(orgId) ?? [])
            .toSorted((left, right) => {
              if (!args.where?.OR) {
                const sync =
                  (left.lastSyncAt?.getTime() ?? 0) -
                  (right.lastSyncAt?.getTime() ?? 0);
                if (sync !== 0) return sync;
              }
              const attempt =
                (left.lastErrorAt?.getTime() ?? 0) -
                (right.lastErrorAt?.getTime() ?? 0);
              if (attempt !== 0) return attempt;
              const expiry =
                (left.watchExpiresAt?.getTime() ?? 0) -
                (right.watchExpiresAt?.getTime() ?? 0);
              if (expiry !== 0) return expiry;
              const created = left.createdAt.getTime() - right.createdAt.getTime();
              return created !== 0 ? created : left.id.localeCompare(right.id);
            })
            .slice(0, args.take);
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
  GmailPushRetryableError: class GmailPushRetryableError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = "GmailPushRetryableError";
    }
  },
  processGmailHistoryCatchUp: mocks.processCatchUp,
}));
vi.mock("@/lib/observe", () => ({ captureError: mocks.captureError }));

import {
  MAX_GMAIL_HISTORY_CATCHUPS_PER_RUN,
  GMAIL_WATCH_RENEW_BEFORE_MS,
  MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN,
  MAX_GMAIL_WATCH_RENEWALS_PER_RUN,
  runGmailWatchRenewalSweep,
} from "@/lib/gmail/watch-renewal";
import { GmailPushRetryableError } from "@/lib/gmail/push";

const date = (value: string) => new Date(value);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.organizations = [];
  mocks.byOrg.clear();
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
        .toSorted((left, right) => left.id.localeCompare(right.id))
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
  mocks.startWatch.mockResolvedValue({
    historyId: "history-next",
    expiresAt: date("2026-07-25T00:00:00Z"),
  });
  mocks.readCurrentHistoryId.mockResolvedValue("101");
  mocks.processCatchUp.mockResolvedValue({
    status: "noop",
    refs: 0,
    classified: 0,
    review: 0,
    skipped: 0,
    failed: 0,
  });
});

describe("Gmail watch renewal", () => {
  it("resumes after the persisted tenant cursor and wraps fairly at the end", async () => {
    mocks.organizations = [
      { id: "org-a" },
      { id: "org-b" },
      { id: "org-c" },
    ];
    mocks.cursors.set("cron:gmail-watch-renewal:org-cursor", "org-b");
    for (const orgId of ["org-a", "org-b", "org-c"]) {
      mocks.byOrg.set(orgId, [
        {
          id: `conn-${orgId.at(-1)}`,
          createdAt: date("2026-01-01T00:00:00Z"),
          watchExpiresAt: null,
          lastErrorAt: null,
        },
      ]);
    }

    const result = await runGmailWatchRenewalSweep({
      limit: 2,
      catchUpLimit: 0,
    });

    expect(result.results.map(({ orgId }) => orgId)).toEqual([
      "org-c",
      "org-a",
    ]);
    expect(result.summary).toMatchObject({ orgs: 2, candidates: 2 });
    expect(mocks.organizationFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { id: { gt: "org-b" } } })
    );
    expect(mocks.organizationFindMany).toHaveBeenNthCalledWith(
      2,
      expect.not.objectContaining({ where: expect.anything() })
    );
    expect(mocks.appConfigUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { value: "org-a", isSecret: true },
      })
    );
  });

  it("queries only active watches due within 48h and isolates renewal failures", async () => {
    const now = date("2026-07-18T12:00:00Z");
    mocks.organizations = [
      { id: "org-a" },
      { id: "org-b" },
    ];
    mocks.byOrg.set("org-a", [
      {
        id: "conn-a",
        createdAt: date("2026-01-01T00:00:00Z"),
        watchExpiresAt: null,
        lastErrorAt: null,
      },
    ]);
    mocks.byOrg.set("org-b", [
      {
        id: "conn-b",
        createdAt: date("2026-01-02T00:00:00Z"),
        watchExpiresAt: date("2026-07-19T00:00:00Z"),
        lastErrorAt: null,
      },
    ]);
    mocks.startWatch.mockImplementation(
      async (_orgId: string, connectionId: string) => {
        if (connectionId === "conn-b") throw new Error("watch rejected");
        return {
          historyId: "history-next",
          expiresAt: date("2026-07-25T00:00:00Z"),
        };
      }
    );

    const result = await runGmailWatchRenewalSweep({
      now,
      catchUpLimit: 0,
    });

    expect(result).toMatchObject({
      results: [
        { orgId: "org-a", connectionId: "conn-a", ok: true },
        { orgId: "org-b", connectionId: "conn-b", ok: false },
      ],
      summary: {
        orgs: 2,
        candidates: 2,
        connections: 2,
        renewed: 1,
        failed: 1,
      },
      failed: true,
    });
    expect(mocks.connectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-b",
        orgId: "org-b",
        status: "Active",
        OR: [
          { lastErrorCode: null },
          { lastErrorCode: "gmail_watch_renewal_failed" },
        ],
      },
      data: {
        lastErrorCode: "gmail_watch_renewal_failed",
        lastErrorAt: now,
      },
    });
    expect(mocks.captureError).toHaveBeenCalledWith(expect.any(Error), {
      scope: "cron.gmail-watch-renewal.connection",
      extra: { orgId: "org-b", connectionId: "conn-b" },
    });
    expect(mocks.connectionFindMany).toHaveBeenCalledWith(
      "org-a",
      expect.objectContaining({
        where: {
          orgId: "org-a",
          status: "Active",
          OR: [
            { watchExpiresAt: null },
            {
              watchExpiresAt: {
                lte: new Date(now.getTime() + GMAIL_WATCH_RENEW_BEFORE_MS),
              },
            },
          ],
        },
        orderBy: [
          { lastErrorAt: { sort: "asc", nulls: "first" } },
          { watchExpiresAt: { sort: "asc", nulls: "first" } },
          { createdAt: "asc" },
          { id: "asc" },
        ],
        take: MAX_GMAIL_WATCH_RENEWALS_PER_RUN,
      })
    );
    expect(GMAIL_WATCH_RENEW_BEFORE_MS).toBe(48 * 60 * 60_000);
  });

  it("round-robins additional mailboxes only after every tenant gets a first pick", async () => {
    mocks.organizations = [{ id: "org-a" }, { id: "org-b" }];
    mocks.byOrg.set(
      "org-a",
      ["a-1", "a-2", "a-3"].map((id) => ({
        id,
        createdAt: date(`2026-01-0${id.at(-1)}T00:00:00Z`),
        watchExpiresAt: null,
        lastErrorAt: null,
      }))
    );
    mocks.byOrg.set(
      "org-b",
      ["b-1", "b-2"].map((id) => ({
        id,
        createdAt: date(`2026-01-0${id.at(-1)}T00:00:00Z`),
        watchExpiresAt: null,
        lastErrorAt: null,
      }))
    );

    const result = await runGmailWatchRenewalSweep({
      limit: 5,
      catchUpLimit: 0,
    });

    expect(
      result.results.map(({ orgId, connectionId }) => [
        orgId,
        connectionId,
      ])
    ).toEqual([
      ["org-a", "a-1"],
      ["org-b", "b-1"],
      ["org-a", "a-2"],
      ["org-b", "b-2"],
      ["org-a", "a-3"],
    ]);
  });

  it("hard-caps both tenant scans and renewal work", async () => {
    mocks.organizations = Array.from(
      { length: MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN + 5 },
      (_, index) => ({ id: `org-${String(index).padStart(3, "0")}` })
    );
    const scanOnly = await runGmailWatchRenewalSweep({
      limit: 999,
      catchUpLimit: 0,
    });

    expect(scanOnly.summary).toMatchObject({
      orgs: MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN,
      candidates: 0,
      connections: 0,
      orgScanLimitReached: true,
      renewalLimitReached: false,
    });
    expect(scanOnly.failed).toBe(true);
    expect(mocks.connectionFindMany).toHaveBeenCalledTimes(
      MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN
    );
    expect(mocks.appConfigUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { value: "org-499", isSecret: true },
      })
    );

    vi.clearAllMocks();
    mocks.cursors.clear();
    for (const { id: orgId } of mocks.organizations) {
      mocks.byOrg.set(orgId, [
        {
          id: `conn-${orgId}`,
          createdAt: date("2026-01-01T00:00:00Z"),
          watchExpiresAt: null,
          lastErrorAt: null,
        },
      ]);
    }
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
    mocks.appConfigFindUnique.mockResolvedValue(null);
    mocks.appConfigUpsert.mockResolvedValue({ id: "cursor-row" });
    mocks.connectionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.startWatch.mockResolvedValue({
      historyId: "history-next",
      expiresAt: date("2026-07-25T00:00:00Z"),
    });

    const bounded = await runGmailWatchRenewalSweep({
      limit: 999,
      catchUpLimit: 0,
    });

    expect(bounded.results).toHaveLength(MAX_GMAIL_WATCH_RENEWALS_PER_RUN);
    expect(bounded.summary.orgs).toBe(MAX_GMAIL_WATCH_RENEWALS_PER_RUN);
    expect(bounded.summary).toMatchObject({
      orgScanLimitReached: false,
      renewalLimitReached: true,
    });
    expect(bounded.failed).toBe(true);
    expect(mocks.startWatch).toHaveBeenCalledTimes(
      MAX_GMAIL_WATCH_RENEWALS_PER_RUN
    );
  });

  it("reuses users.watch historyId for overlapping catch-up work", async () => {
    mocks.organizations = [{ id: "org-a" }];
    const candidate = {
      id: "conn-a",
      createdAt: date("2026-01-01T00:00:00Z"),
      watchExpiresAt: null,
      lastErrorAt: null,
      lastSyncAt: null,
      historyId: "100",
    };
    mocks.byOrg.set("org-a", [candidate]);
    mocks.catchUpByOrg.set("org-a", [candidate]);
    mocks.startWatch.mockResolvedValue({
      historyId: "105",
      expiresAt: date("2026-07-25T00:00:00Z"),
    });
    mocks.processCatchUp.mockResolvedValue({
      status: "processed",
      refs: 2,
      classified: 1,
      review: 1,
      skipped: 0,
      failed: 0,
    });

    const result = await runGmailWatchRenewalSweep({
      limit: 1,
      catchUpLimit: 1,
    });

    expect(mocks.readCurrentHistoryId).not.toHaveBeenCalled();
    expect(mocks.processCatchUp).toHaveBeenCalledWith(
      {
        orgId: "org-a",
        connectionId: "conn-a",
        historyId: "100",
      },
      "105",
      { deadlineAtMs: expect.any(Number) }
    );
    expect(result.catchUps).toEqual([
      expect.objectContaining({
        connectionId: "conn-a",
        targetSource: "watch",
        status: "processed",
        refs: 2,
      }),
    ]);
    expect(result.summary).toMatchObject({
      catchUps: 1,
      caughtUp: 1,
      catchUpDeferred: 0,
      catchUpFailed: 0,
    });
  });

  it("uses profile history for non-renewed mailboxes and rotates attempts", async () => {
    mocks.organizations = [{ id: "org-a" }];
    mocks.catchUpByOrg.set("org-a", [
      {
        id: "conn-a",
        createdAt: date("2026-01-01T00:00:00Z"),
        watchExpiresAt: date("2026-07-30T00:00:00Z"),
        lastErrorAt: null,
        lastSyncAt: null,
        historyId: "100",
      },
    ]);
    mocks.readCurrentHistoryId.mockResolvedValue("103");

    const result = await runGmailWatchRenewalSweep({
      limit: 0,
      catchUpLimit: 1,
      now: date("2026-07-19T12:00:00Z"),
    });

    expect(mocks.readCurrentHistoryId).toHaveBeenCalledWith(
      "org-a",
      "conn-a"
    );
    expect(mocks.processCatchUp).toHaveBeenCalledWith(
      expect.objectContaining({ historyId: "100" }),
      "103",
      { deadlineAtMs: expect.any(Number) }
    );
    expect(result.catchUps[0]).toMatchObject({
      targetSource: "profile",
      status: "noop",
    });
    expect(mocks.connectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Active",
      },
      data: { lastSyncAt: date("2026-07-19T12:00:00Z") },
    });
    expect(mocks.appConfigUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "cron:gmail-history-catchup:org-cursor" },
        update: { value: "org-a", isSecret: true },
      })
    );
  });

  it("reports bounded continuation as deferred without advancing health to failure", async () => {
    mocks.organizations = [{ id: "org-a" }];
    mocks.catchUpByOrg.set("org-a", [
      {
        id: "conn-a",
        createdAt: date("2026-01-01T00:00:00Z"),
        watchExpiresAt: null,
        lastErrorAt: null,
        historyId: "100",
      },
    ]);
    mocks.processCatchUp.mockRejectedValue(
      new GmailPushRetryableError("bounded", "classification_limit")
    );

    const result = await runGmailWatchRenewalSweep({
      limit: 0,
      catchUpLimit: 1,
    });

    expect(result.catchUps[0]).toMatchObject({
      status: "deferred",
      code: "classification_limit",
    });
    expect(result.summary.catchUpDeferred).toBe(1);
    expect(result.failed).toBe(false);
    expect(mocks.captureError).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        scope: "cron.gmail-history-catchup.connection",
      })
    );
  });

  it("surfaces non-retryable catch-up failures without overwriting another subsystem", async () => {
    mocks.organizations = [{ id: "org-a" }];
    mocks.catchUpByOrg.set("org-a", [
      {
        id: "conn-a",
        createdAt: date("2026-01-01T00:00:00Z"),
        watchExpiresAt: null,
        lastErrorAt: null,
        historyId: "100",
      },
    ]);
    mocks.processCatchUp.mockRejectedValue(new Error("provider unavailable"));

    const result = await runGmailWatchRenewalSweep({
      limit: 0,
      catchUpLimit: 1,
    });

    expect(result.catchUps[0]).toMatchObject({
      status: "failed",
      code: "Error",
    });
    expect(result.summary.catchUpFailed).toBe(1);
    expect(result.failed).toBe(true);
    expect(mocks.connectionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "conn-a",
        orgId: "org-a",
        status: "Active",
        OR: [
          { lastErrorCode: null },
          { lastErrorCode: "gmail_history_catchup_failed" },
        ],
      },
      data: expect.objectContaining({
        lastErrorCode: "gmail_history_catchup_failed",
      }),
    });
  });
  it("keeps AI catch-up capacity separate from the larger watch budget", () => {
    expect([MAX_GMAIL_WATCH_RENEWALS_PER_RUN, MAX_GMAIL_WATCH_RENEWAL_ORGS_PER_RUN, MAX_GMAIL_HISTORY_CATCHUPS_PER_RUN]).toEqual([250, 500, 50]);
  });
});
