import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Retention cron — P1 audit-trail. The file header CLAIMS it "logs the purge
 * itself so the deletion is itself auditable"; until this it didn't. These tests
 * pin the now-true behavior: ONE "retention.purge" AuditLog row PER ORG PER RUN
 * (not per deleted row), written INSIDE that org's withOrg tx, carrying the
 * per-table delete counts in changes, actor = the "cron" system actor.
 *
 * Seam: the route reads orgs through the default `@/lib/db` export, deletes +
 * audits inside `withOrg`, and gates on `@/lib/timing-safe`. We mock all three
 * (plus @/lib/observe) and drive withOrg's callback with a fake tx so the delete
 * + audit paths execute and we assert on the recorded auditLog.create calls —
 * the same vi.mock seam idiom as invoice-sync.test.ts / settlements.
 */

// --- Auth seam: force authorized so the handler body runs -------------------
vi.mock("@/lib/timing-safe", () => ({
  bearerMatches: () => true,
  safeEqual: () => true,
}));

// --- Observability seam (swallow) -------------------------------------------
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

// --- DB seam: organization.findMany enumerates the orgs to purge ------------
const orgFindMany = vi.fn();
const appConfigFindUnique = vi.fn();
const appConfigUpsert = vi.fn();
vi.mock("@/lib/db", () => ({
  default: {
    organization: { findMany: (...a: unknown[]) => orgFindMany(...a) },
    appConfig: {
      findUnique: (...a: unknown[]) => appConfigFindUnique(...a),
      upsert: (...a: unknown[]) => appConfigUpsert(...a),
    },
  },
}));

const reconcileStorageWriteIntents = vi.fn();
vi.mock("@/lib/storage-write-intent", () => ({
  reconcileStorageWriteIntents: (...args: unknown[]) =>
    reconcileStorageWriteIntents(...args),
}));

// --- withOrg seam: run the callback with a per-org fake tx. Each tx records
// its delete counts + the audit row so tests can assert on both. -------------
const auditCreate = vi.fn();
const auditDelete = vi.fn();
const deleteCounts = { audit: 0, job: 0, update: 0 };
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      auditLog: {
        deleteMany: (...a: unknown[]) => auditDelete(...a),
        create: (...a: unknown[]) => auditCreate(...a),
      },
      ingestionJob: { deleteMany: async () => ({ count: deleteCounts.job }) },
      processedUpdate: { deleteMany: async () => ({ count: deleteCounts.update }) },
    }),
}));

// --- R10 checkpoint reaper seam --------------------------------------------
// The reaper opens its OWN per-thread `withOrg` transactions against tables the
// fake tx above does not model, and its behaviour is proven on real Postgres in
// `src/lib/graph/graphs/graphs.db.test.ts`. What THIS file is responsible for is
// narrower and was the actual gap: that the cron CALLS it, per org, and folds
// its counts into the same per-org receipt.
const reapCalls: string[] = [];
vi.mock("@/lib/graph/graphs/retention", () => ({
  reapGraphCheckpoints: async (orgId: string) => {
    reapCalls.push(orgId);
    return {
      orgId,
      threadsExamined: 5,
      threadsReaped: 2,
      checkpointsDeleted: 7,
      writesDeleted: 4,
      truncated: false,
      reaped: [],
    };
  },
}));

import { GET } from "./route";

function req(): Request {
  // The timing-safe comparison is mocked true, so the header value is irrelevant.
  return new Request("https://x.test/api/cron/retention", {
    headers: { authorization: "Bearer whatever" },
  });
}

beforeEach(() => {
  orgFindMany.mockReset();
  appConfigFindUnique.mockReset().mockResolvedValue(null);
  appConfigUpsert.mockReset().mockResolvedValue({});
  reconcileStorageWriteIntents.mockReset().mockResolvedValue({
    scanned: 0,
    cleaned: 0,
    receipted: 0,
    failed: 0,
    deadlineReached: false,
  });
  auditCreate.mockReset().mockResolvedValue({});
  auditDelete.mockReset().mockResolvedValue({ count: deleteCounts.audit });
  deleteCounts.audit = 0;
  deleteCounts.job = 0;
  deleteCounts.update = 0;
  reapCalls.length = 0;
  process.env.CRON_JOB_KEY = "test-secret";
});

describe("retention cron — P1 audit trail (retention.purge)", () => {
  it("writes ONE retention.purge row per org with per-table counts in changes", async () => {
    orgFindMany.mockResolvedValue([{ id: "orgA" }, { id: "orgB" }]);
    deleteCounts.audit = 3;
    deleteCounts.job = 2;
    deleteCounts.update = 1;

    const res = await GET(req() as never);
    const body = (await res.json()) as { orgs: number; purgedAuditLogs: number };
    expect(body.orgs).toBe(2);

    // One-per-org-per-run: two orgs → exactly two audit rows.
    expect(auditCreate).toHaveBeenCalledTimes(2);
    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("retention.purge");
    expect(data.entityType).toBe("Organization");
    expect(data.entityId).toBe("orgA");
    expect(data.userId).toBe("system:cron");
    expect(data.role).toBe("system");
    // Per-table counts serialized into changes.
    const changes = String(data.changes);
    expect(changes).toContain("purgedAuditLogs");
    expect(changes).toContain("purgedJobs");
    expect(changes).toContain("purgedUpdates");
    expect(changes).toContain('"purgedAuditLogs":0');
    expect(auditDelete).not.toHaveBeenCalled();
  });

  it("reaps graph checkpoints PER ORG and reports the counts (R10)", async () => {
    orgFindMany.mockResolvedValue([{ id: "orgA" }, { id: "orgB" }]);

    const res = await GET(req() as never);
    const body = (await res.json()) as {
      purgedCheckpoints: number;
      perOrg: { orgId: string; purgedCheckpoints: number }[];
    };

    // Per org, not once for the deployment: retention is a tenant-scoped
    // lifecycle and one org's checkpoints are never bundled with another's.
    expect(reapCalls).toEqual(["orgA", "orgB"]);
    expect(body.purgedCheckpoints).toBe(14);
    expect(body.perOrg.map((o) => o.purgedCheckpoints)).toEqual([7, 7]);

    // …and the deletion is itself auditable, which is this route's whole claim.
    const changes = String(
      (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data.changes
    );
    expect(changes).toContain("purgedCheckpoints");
    expect(changes).toContain("purgedCheckpointWrites");
    expect(changes).toContain("checkpointReapTruncated");
  });

  it("still writes a purge row for an org with ZERO deletes (evidence the run happened)", async () => {
    orgFindMany.mockResolvedValue([{ id: "orgA" }]);
    // all counts stay 0
    await GET(req() as never);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("retention.purge");
    expect(auditDelete).not.toHaveBeenCalled();
  });

  it("no orgs → no audit rows", async () => {
    orgFindMany.mockResolvedValue([]);
    const res = await GET(req() as never);
    const body = (await res.json()) as { orgs: number };
    expect(body.orgs).toBe(0);
    expect(auditCreate).not.toHaveBeenCalled();
    expect(auditDelete).not.toHaveBeenCalled();
  });

  it("resumes storage-intent cleanup after the durable tenant cursor", async () => {
    orgFindMany.mockResolvedValue([
      { id: "orgA" },
      { id: "orgB" },
      { id: "orgC" },
    ]);
    appConfigFindUnique.mockResolvedValue({ value: "orgA" });

    await GET(req() as never);

    expect(reconcileStorageWriteIntents.mock.calls.map((call) => call[0]))
      .toEqual(["orgB", "orgC", "orgA"]);
    expect(appConfigUpsert).toHaveBeenLastCalledWith(
      expect.objectContaining({
        update: { value: "orgA", isSecret: true },
      })
    );
  });
});
