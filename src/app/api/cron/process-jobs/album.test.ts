import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * process-jobs worker — album grouping: the settle window, group-claim atomicity,
 * and album reply text. The claim tx is mocked at the level the route uses
 * (findMany → scripted Pending rows; updateMany → recorded claim/status writes).
 * ingest is stubbed so no network/DB runs — we assert WHICH units the worker
 * claims + processes and what it replies.
 *
 * Auth is bypassed (timing-safe mocked true + CRON_JOB_KEY set). prisma is only
 * used for organization.findMany (one org). withOrg runs against our scenario tx.
 */
vi.hoisted(() => {
  process.env.CRON_JOB_KEY = "test-secret";
});
const customerUpdateScheduler = vi.hoisted(() => ({
  run: vi.fn(),
}));
const mobilePushReceiptScheduler = vi.hoisted(() => ({
  run: vi.fn(),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/timing-safe", () => ({ safeEqual: () => true, bearerMatches: () => true }));

vi.mock("@/lib/db", () => ({
  default: { organization: { findMany: vi.fn(async () => [{ id: "org1" }]) } },
}));

// The vi.fn<> generic sets a variadic CALL signature (so the wrapper's spread
// typechecks) while the impl ignores args (no named param → no unused-var warning).
const downloadByFileId = vi.fn<(...a: unknown[]) => Promise<{ buffer: Buffer; base64: string }>>(
  async () => ({ buffer: Buffer.from("x"), base64: "eA==" })
);
const ingestDocument = vi.fn<(...a: unknown[]) => Promise<{ loadId: string; needsReview: boolean }>>(
  async () => ({ loadId: "load-single", needsReview: false })
);
const ingestAlbum = vi.fn<(...a: unknown[]) => Promise<{ loadId: string; needsReview: boolean }>>(
  async () => ({ loadId: "load-album", needsReview: false })
);
const sendTelegramMessage = vi.fn<(...a: unknown[]) => Promise<void>>(async () => {});
// Wrapper-forwarding (not a bare `{ downloadByFileId }`) so the factory's variable
// refs are DEFERRED to call time — vi.mock hoists the factory above these consts.
vi.mock("@/lib/telegram/ingest", () => ({
  downloadByFileId: (...a: unknown[]) => downloadByFileId(...a),
  ingestDocument: (...a: unknown[]) => ingestDocument(...a),
  ingestAlbum: (...a: unknown[]) => ingestAlbum(...a),
  sendTelegramMessage: (...a: unknown[]) => sendTelegramMessage(...a),
}));
vi.mock("@/lib/gmail/customer-update-scheduler", () => ({
  runGmailCustomerUpdateSweep: (...args: unknown[]) =>
    customerUpdateScheduler.run(...args),
}));
vi.mock("@/lib/mobile/push-receipts", () => ({
  runMobilePushReceiptSweep: (...args: unknown[]) =>
    mobilePushReceiptScheduler.run(...args),
}));

// ---- Scenario tx: scripted findMany + recording updateMany --------------------
type Row = {
  id: string; fileId: string; chatId: string; kind: string;
  mimeType: string | null; filename: string | null; orgId: string;
  attempts: number; maxAttempts: number; mediaGroupId: string | null; createdAt: Date;
  status: string;
};
let pendingRows: Row[];
// Prior-processed sibling jobs (non-Pending, same mediaGroupId) the STRAGGLER-
// detection query returns. Default empty = no album was previously claimed.
let siblingRows: Array<{ chatId: string; mediaGroupId: string | null; loadId: string | null }>;
let claimResultFor: (id: string) => number; // count returned by the claim updateMany
const updateManyCalls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];

function makeTx() {
  return {
    ingestionJob: {
      // Pending claim query (status:"Pending") → pendingRows. Straggler query
      // (status:{not:"Pending"} + mediaGroupId:{in}) → siblingRows. Else [].
      findMany: vi.fn(async (arg: { where: { status?: unknown; mediaGroupId?: unknown } }) => {
        if (arg.where.status === "Pending") return pendingRows;
        if (arg.where.mediaGroupId != null && typeof arg.where.status === "object") return siblingRows;
        return [];
      }),
      updateMany: vi.fn(async (arg: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        updateManyCalls.push(arg);
        // Reaper (status Processing filter) → 0. Claim/status writes → scripted.
        if (arg.where.status === "Processing") return { count: 0 };
        // A single-id claim (where.id is a string) consults claimResultFor.
        if (typeof arg.where.id === "string") return { count: claimResultFor(arg.where.id as string) };
        return { count: 1 };
      }),
      update: vi.fn(async () => ({})),
    },
  };
}
let currentTx: ReturnType<typeof makeTx>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_o: string, fn: (tx: unknown) => unknown) => fn(currentTx)),
}));

import { GET } from "./route";
import { TelegramFileTooLargeError } from "@/lib/telegram/download-file";

function req(): import("next/server").NextRequest {
  return { headers: { get: () => "Bearer test-secret" }, url: "https://x/api/cron/process-jobs" } as unknown as import("next/server").NextRequest;
}

function row(over: Partial<Row>): Row {
  return {
    id: "j", fileId: "f", chatId: "chat1", kind: "photo", mimeType: "image/jpeg",
    filename: "p.jpg", orgId: "org1", attempts: 0, maxAttempts: 3,
    mediaGroupId: null, createdAt: new Date(), status: "Pending", ...over,
  };
}

const AGO = (ms: number) => new Date(Date.now() - ms);

// The ingest mocks are declared no-arg (so their call sites typecheck across the
// module-mock boundary); read recorded args through an unknown[][] cast.
const callsOf = (fn: { mock: { calls: unknown } }): unknown[][] => fn.mock.calls as unknown[][];
/** The first arg (album members) of the Nth ingestAlbum call. */
const albumArg = (n: number): unknown[] => callsOf(ingestAlbum)[n][0] as unknown[];
/** The text (2nd arg) of the LAST sendTelegramMessage call. */
const lastReply = (): string => {
  const calls = callsOf(sendTelegramMessage);
  return calls[calls.length - 1][1] as string;
};

beforeEach(() => {
  vi.clearAllMocks();
  downloadByFileId.mockImplementation(async () => ({
    buffer: Buffer.from("x"),
    base64: "eA==",
  }));
  customerUpdateScheduler.run.mockResolvedValue({
    results: [],
    summary: {
      orgs: 0,
      attempted: 0,
      sent: 0,
      failed: 0,
      unknown: 0,
      paused: 0,
      recovered: 0,
      errors: 0,
      deadlineReached: false,
    },
  });
  mobilePushReceiptScheduler.run.mockResolvedValue({
    orgs: 0,
    requested: 0,
    delivered: 0,
    errors: 0,
    pending: 0,
    missing: 0,
    disabledDevices: 0,
    requestFailures: 0,
    deadlineReached: false,
  });
  updateManyCalls.length = 0;
  siblingRows = []; // no prior-claimed album unless a test scripts one
  claimResultFor = () => 1; // every claim succeeds unless a test overrides
  currentTx = makeTx();
});

describe("customer update scheduler integration", () => {
  it("runs the bounded outbound sweep and reports its health separately", async () => {
    pendingRows = [];
    customerUpdateScheduler.run.mockResolvedValueOnce({
      results: [
        { orgId: "org1", deliveryId: "delivery-1", status: "sent" },
      ],
      summary: {
        orgs: 1,
        attempted: 1,
        sent: 1,
        failed: 0,
        unknown: 0,
        paused: 0,
        recovered: 0,
        errors: 0,
        deadlineReached: false,
      },
    });

    const response = await GET(req());
    const body = await response.json();

    expect(customerUpdateScheduler.run).toHaveBeenCalledWith({
      deadlineAt: expect.any(Number),
      maxDeliveries: 10,
      maxOrgs: 50,
      concurrency: 3,
    });
    expect(body.gmailUpdatesSent).toBe(1);
    expect(body.gmailCustomerUpdates).toMatchObject({
      attempted: 1,
      sent: 1,
      errors: 0,
    });
    expect(body.claimed).toBe(0);
  });
});

describe("push receipt scheduler integration", () => {
  it("reports bounded deadline exhaustion separately from provider failures", async () => {
    pendingRows = [];
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mobilePushReceiptScheduler.run.mockResolvedValueOnce({
      orgs: 2,
      requested: 3,
      delivered: 2,
      errors: 0,
      pending: 1,
      missing: 0,
      disabledDevices: 0,
      requestFailures: 0,
      deadlineReached: true,
    });

    try {
      const response = await GET(req());
      const body = await response.json();

      expect(mobilePushReceiptScheduler.run).toHaveBeenCalledWith({
        deadlineAt: expect.any(Number),
        maxOrgs: 100,
      });
      expect(body.pushReceiptDeadlineReached).toBe(true);
      expect(body.pushReceiptRequestFailures).toBe(0);
      expect(body.mobilePushReceipts).toMatchObject({
        deadlineReached: true,
        requestFailures: 0,
      });
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('"status":"error"')
      );
    } finally {
      errorLog.mockRestore();
    }
  });
});

describe("album settle window", () => {
  it("does NOT claim a FRESH album (newest member within the settle window)", async () => {
    // Two members, newest arrived 5s ago → still half-arrived (< 60s window).
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(20_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(5_000) }),
    ];
    const res = await GET(req());
    const body = await res.json();
    expect(body.claimed).toBe(0);
    expect(ingestAlbum).not.toHaveBeenCalled();
    // No claim updateMany for either album member id.
    const claimedIds = updateManyCalls.filter((c) => typeof c.where.id === "string").map((c) => c.where.id);
    expect(claimedIds).not.toContain("a1");
    expect(claimedIds).not.toContain("a2");
  });

  it("CLAIMS a SETTLED album (newest member older than the settle window) as ONE unit", async () => {
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(90_000) }),
    ];
    const res = await GET(req());
    const body = await res.json();
    expect(body.claimed).toBe(2); // both members claimed
    expect(body.done).toBe(1); // ONE unit → one load
    expect(ingestAlbum).toHaveBeenCalledTimes(1);
    expect(ingestDocument).not.toHaveBeenCalled();
    // ingestAlbum got both members, page-ordered (createdAt asc: a2 older? no — a1 is
    // older/earlier so it comes first in createdAt-asc order).
    const members = albumArg(0);
    expect(members).toHaveLength(2);
  });

  it("does NOT gate a NON-album (single) job on the settle window — claimed immediately", async () => {
    pendingRows = [row({ id: "s1", mediaGroupId: null, kind: "document", createdAt: AGO(1_000) })];
    const res = await GET(req());
    const body = await res.json();
    expect(body.claimed).toBe(1);
    expect(body.done).toBe(1);
    expect(ingestDocument).toHaveBeenCalledTimes(1);
    expect(ingestAlbum).not.toHaveBeenCalled();
  });
});

describe("album byte and concurrency boundaries", () => {
  it("dead-letters a standalone oversized file without paid retries", async () => {
    pendingRows = [row({
      id: "oversized-single",
      fileId: "oversized-file",
      mediaGroupId: null,
      kind: "document",
      createdAt: AGO(120_000),
    })];
    downloadByFileId.mockRejectedValueOnce(new TelegramFileTooLargeError());

    const response = await GET(req());
    const body = await response.json();

    expect(body.failed).toBe(1);
    expect(body.retried).toBe(0);
    expect(updateManyCalls).toContainEqual(expect.objectContaining({
      where: { id: { in: ["oversized-single"] } },
      data: expect.objectContaining({ status: "Failed", nextAttemptAt: null }),
    }));
  });

  it("fails an over-page-limit album before downloading and never retries it", async () => {
    pendingRows = Array.from({ length: 10 }, (_, index) => row({
      id: `too-many-${index + 1}`,
      fileId: `file-${index + 1}`,
      mediaGroupId: "MG-TOO-MANY",
      createdAt: AGO(180_000 - index),
    }));

    const response = await GET(req());
    const body = await response.json();

    expect(downloadByFileId).not.toHaveBeenCalled();
    expect(ingestAlbum).not.toHaveBeenCalled();
    expect(body.failed).toBe(1);
    expect(body.retried).toBe(0);
    expect(updateManyCalls).toContainEqual(expect.objectContaining({
      where: { id: { in: pendingRows.map((item) => item.id) } },
      data: expect.objectContaining({ status: "Failed", nextAttemptAt: null }),
    }));
    expect(lastReply()).toContain("at most 4 are supported");
  });

  it("downloads an accepted four-page album with at most two requests in flight", async () => {
    pendingRows = Array.from({ length: 4 }, (_, index) => row({
      id: `bounded-${index + 1}`,
      fileId: `bounded-file-${index + 1}`,
      mediaGroupId: "MG-BOUNDED",
      createdAt: AGO(180_000 - index),
    }));
    let active = 0;
    let maxActive = 0;
    downloadByFileId.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return { buffer: Buffer.from("page"), base64: "cGFnZQ==" };
    });

    await GET(req());

    expect(downloadByFileId).toHaveBeenCalledTimes(4);
    expect(maxActive).toBe(2);
    expect(albumArg(0)).toHaveLength(4);
  });
});

describe("group claim atomicity", () => {
  it("claims EVERY member of a settled group (one claim updateMany per member)", async () => {
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(115_000) }),
      row({ id: "a3", mediaGroupId: "MG", createdAt: AGO(110_000) }),
    ];
    await GET(req());
    const claimedIds = updateManyCalls
      .filter((c) => c.data.status === "Processing" && typeof c.where.id === "string")
      .map((c) => c.where.id);
    expect(claimedIds).toEqual(["a1", "a2", "a3"]);
  });

  it("SKIPS the whole group when a member is already taken (claim count 0) — a concurrent worker owns it", async () => {
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(115_000) }),
    ];
    // a2 was concurrently claimed by another worker → its claim returns 0.
    claimResultFor = (id) => (id === "a2" ? 0 : 1);
    const res = await GET(req());
    const body = await res.json();
    // The group is NOT processed (partial claim → skip whole unit this tick).
    expect(ingestAlbum).not.toHaveBeenCalled();
    expect(body.done).toBe(0);
  });

  it("groups members of DIFFERENT albums into separate units", async () => {
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG1", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG1", createdAt: AGO(115_000) }),
      row({ id: "b1", mediaGroupId: "MG3", kind: "photo", createdAt: AGO(120_000) }),
      row({ id: "b2", mediaGroupId: "MG3", kind: "photo", createdAt: AGO(118_000) }),
    ];
    const res = await GET(req());
    const body = await res.json();
    expect(ingestAlbum).toHaveBeenCalledTimes(2); // two distinct multi-member groups
    expect(body.done).toBe(2);
    expect(albumArg(0)).toHaveLength(2); // MG1 has 2 pages
    expect(albumArg(1)).toHaveLength(2); // MG3 has 2 pages
  });

  // F2: a group that resolves to a SINGLE Pending member (its siblings were reaped/
  // rate-limited/never arrived) and is NOT a known straggler must NOT be ingested as
  // an album-of-1 (its one-element album hash can never dedup against the same photo
  // re-forwarded plain). It routes through the standalone photo path instead.
  it("routes a lone album member (no prior sibling) through the SINGLE path, not album-of-1", async () => {
    pendingRows = [row({ id: "b1", mediaGroupId: "MG2", kind: "photo", createdAt: AGO(120_000) })];
    const res = await GET(req());
    const body = await res.json();
    expect(body.done).toBe(1);
    expect(ingestAlbum).not.toHaveBeenCalled(); // NOT an album-of-1
    expect(ingestDocument).toHaveBeenCalledTimes(1); // standalone byte-hash dedup path
  });
});

describe("album reply text", () => {
  it("tells the user it processed N pages into ONE load", async () => {
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(115_000) }),
      row({ id: "a3", mediaGroupId: "MG", createdAt: AGO(110_000) }),
    ];
    await GET(req());
    const reply = lastReply();
    expect(reply).toMatch(/3 pages/i);
    expect(reply).toMatch(/one load/i);
  });

  it("a flagged album reply names the page count AND the review warning", async () => {
    ingestAlbum.mockResolvedValueOnce({ loadId: "load-album", needsReview: true });
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(120_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(115_000) }),
    ];
    await GET(req());
    const reply = lastReply();
    expect(reply).toMatch(/2 pages/i);
    expect(reply).toMatch(/uncertain/i);
  });

  it("the single-job reply is UNCHANGED (no page-count wording)", async () => {
    pendingRows = [row({ id: "s1", mediaGroupId: null, kind: "document", createdAt: AGO(1_000) })];
    await GET(req());
    const reply = lastReply();
    expect(reply).toBe("✅ Parsed and added to the Ledger!");
  });
});

// F1/F4/F5: a member that arrives AFTER its album was already claimed + ingested
// (Telegram retry / network stall, past the settle window) forms a fresh Pending
// group. It must be recognized as a straggler and marked Done linked to the
// existing load — NEVER re-parsed into a phantom second Load with a subset hash.
describe("late album member (straggler)", () => {
  it("does NOT create a second Load for a member arriving after the album was ingested", async () => {
    // a3 lands late; a1,a2 already Done for the same media group (with load L1).
    pendingRows = [row({ id: "a3", mediaGroupId: "MG", chatId: "chat1", createdAt: AGO(120_000) })];
    siblingRows = [{ chatId: "chat1", mediaGroupId: "MG", loadId: "L1" }];
    const res = await GET(req());
    const body = await res.json();
    // NEITHER ingest path runs — no new load is minted.
    expect(ingestAlbum).not.toHaveBeenCalled();
    expect(ingestDocument).not.toHaveBeenCalled();
    expect(body.done).toBe(1); // straggler still resolved (marked Done)
    // The straggler is marked Done and linked to the existing load L1.
    const doneWrite = updateManyCalls.find(
      (c) => c.data.status === "Done" && Array.isArray((c.where.id as { in?: unknown[] })?.in)
    );
    expect(doneWrite?.data.loadId).toBe("L1");
  });

  it("still marks the straggler Done even if the sibling had no loadId", async () => {
    pendingRows = [row({ id: "a3", mediaGroupId: "MG", chatId: "chat1", createdAt: AGO(120_000) })];
    siblingRows = [{ chatId: "chat1", mediaGroupId: "MG", loadId: null }];
    const res = await GET(req());
    const body = await res.json();
    expect(ingestAlbum).not.toHaveBeenCalled();
    expect(ingestDocument).not.toHaveBeenCalled();
    expect(body.done).toBe(1);
  });
});

// F3/F7: a steady stream of single jobs must NOT starve settled albums out of the
// batch. Singles and album groups share the BATCH budget, interleaved by createdAt,
// so the OLDEST-waiting unit is always claimed regardless of type.
describe("batch fairness (albums not starved by singles)", () => {
  it("claims an OLD settled album even when >= BATCH singles are also due", async () => {
    // One old album (older than all singles) + 5 newer singles. BATCH=5, so a
    // singles-first policy would claim all 5 singles and starve the album. With
    // createdAt interleaving the older album wins a slot.
    pendingRows = [
      row({ id: "a1", mediaGroupId: "MG", createdAt: AGO(300_000) }),
      row({ id: "a2", mediaGroupId: "MG", createdAt: AGO(299_000) }),
      row({ id: "s1", mediaGroupId: null, kind: "document", createdAt: AGO(120_000) }),
      row({ id: "s2", mediaGroupId: null, kind: "document", createdAt: AGO(110_000) }),
      row({ id: "s3", mediaGroupId: null, kind: "document", createdAt: AGO(100_000) }),
      row({ id: "s4", mediaGroupId: null, kind: "document", createdAt: AGO(90_000) }),
      row({ id: "s5", mediaGroupId: null, kind: "document", createdAt: AGO(80_000) }),
    ];
    await GET(req());
    expect(ingestAlbum).toHaveBeenCalledTimes(1); // the album got a slot
    expect(albumArg(0)).toHaveLength(2);
  });

  it("never claims more slow units than can finish inside the route deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-14T12:00:00.000Z"));
    try {
      pendingRows = Array.from({ length: 5 }, (_, index) =>
        row({
          id: `slow-${index + 1}`,
          mediaGroupId: null,
          kind: "document",
          createdAt: AGO(120_000 - index * 1_000),
        })
      );
      ingestDocument.mockImplementation(async () => {
        vi.setSystemTime(new Date(Date.now() + 80_000));
        return { loadId: "load-slow", needsReview: false };
      });

      const response = await GET(req());
      const body = await response.json();

      expect(ingestDocument).toHaveBeenCalledTimes(2);
      expect(body).toMatchObject({
        claimed: 2,
        done: 2,
        deferredByDeadline: 0,
        ingestionDeadlineReached: true,
      });
      const claimedIds = updateManyCalls
        .filter((call) => call.data.status === "Processing" && typeof call.where.id === "string")
        .map((call) => call.where.id);
      expect(claimedIds).toEqual(["slow-1", "slow-2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases not-yet-started claims when one unit overruns its reservation", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-14T12:00:00.000Z"));
    try {
      pendingRows = Array.from({ length: 3 }, (_, index) =>
        row({
          id: `overrun-${index + 1}`,
          mediaGroupId: null,
          kind: "document",
          createdAt: AGO(120_000 - index * 1_000),
        })
      );
      ingestDocument.mockImplementation(async () => {
        vi.setSystemTime(new Date(Date.now() + 220_000));
        return { loadId: "load-overrun", needsReview: false };
      });

      const response = await GET(req());
      const body = await response.json();

      expect(ingestDocument).toHaveBeenCalledTimes(1);
      expect(body).toMatchObject({
        claimed: 1,
        done: 1,
        deferredByDeadline: 1,
        ingestionDeadlineReached: true,
      });
      expect(updateManyCalls).toContainEqual({
        where: {
          id: { in: ["overrun-2"] },
          status: "Processing",
        },
        data: { status: "Pending", attempts: { decrement: 1 } },
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
