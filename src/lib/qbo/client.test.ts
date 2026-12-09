import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import { computeExpiresAt } from "./client";

describe("computeExpiresAt (QBO token expiry skew)", () => {
  const NOW = 1_750_000_000_000;
  it("expires 60s early so an in-flight request never uses a dying token", () => {
    expect(computeExpiresAt(3600, NOW)).toBe(NOW + 3540 * 1000);
  });
  it("floors at 'already expired' for tiny/zero lifetimes instead of going negative", () => {
    expect(computeExpiresAt(30, NOW)).toBe(NOW);
    expect(computeExpiresAt(0, NOW)).toBe(NOW);
  });
});

/**
 * Concurrency machinery for getValidAccessToken (audit #10 refresh race + #20
 * non-atomic store). We mock the three seams the client talks to — org-config
 * (getOrgConfig / setOrgConfigMany), with-org (withOrg runs the callback with a
 * fake tx exposing orgConfig.updateMany/upsert/findMany), and fetch-timeout
 * (fetchWithTimeout) — and back them all with ONE in-memory row store per test
 * so the real CAS/single-flight logic runs against a controllable substrate.
 *
 * The single-flight Map is module-level, so each test does vi.resetModules() +
 * a fresh dynamic import of ./client (see loadClient) — no flight leaks across
 * tests. Distinct orgIds per test are belt-and-suspenders on top of that.
 */

const QBO = {
  accessToken: "qbo_access_token",
  refreshToken: "qbo_refresh_token",
  realmId: "qbo_realm_id",
  expiresAt: "qbo_token_expires_at",
} as const;

/** Per-test mutable store shared by every mocked seam. */
type MockFetch = (url: string, init: { body: string }) => Promise<
  ReturnType<typeof tokenResponse> | ReturnType<typeof errorResponse>
>;

interface Harness {
  rows: Map<string, string>; // key -> value (single org per test)
  fetch: Mock<MockFetch>;
}

let h: Harness;

// A row store keyed by config key. `orgId` is validated but otherwise ignored —
// each test uses one org, so we don't namespace by it.
function makeStore(initial: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(initial));
}

vi.mock("@/lib/org-config", () => ({
  getOrgConfig: vi.fn(async (_orgId: string, key: string) => h.rows.get(key) ?? null),
  setOrgConfigMany: vi.fn(
    async (_orgId: string, entries: { key: string; value: string }[]) => {
      for (const e of entries) h.rows.set(e.key, e.value);
    }
  ),
}));

vi.mock("@/lib/with-org", () => ({
  // Run the callback with a fake tx whose orgConfig methods read/write h.rows.
  withOrg: vi.fn(async (_orgId: string, fn: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      orgConfig: {
        findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
          where.key.in
            .filter((k) => h.rows.has(k))
            .map((k) => ({ key: k, value: h.rows.get(k)! })),
        updateMany: async ({
          where,
          data,
        }: {
          where: { key: string; value: string };
          data: { value: string };
        }) => {
          // Conditional CAS: only rotate if the stored value still matches.
          if (h.rows.get(where.key) === where.value) {
            h.rows.set(where.key, data.value);
            return { count: 1 };
          }
          return { count: 0 };
        },
        upsert: async ({
          where,
          update,
        }: {
          where: { orgId_key: { key: string } };
          update: { value: string };
        }) => {
          h.rows.set(where.orgId_key.key, update.value);
          return {};
        },
      },
    };
    return fn(tx);
  }),
}));

vi.mock("@/lib/fetch-timeout", () => ({
  fetchWithTimeout: vi.fn((...args: Parameters<MockFetch>) => h.fetch(...args)),
}));

/** Fresh module instance so the module-level single-flight Map starts empty. */
async function loadClient() {
  vi.resetModules();
  return import("./client");
}

/** A Response-like stub for fetchWithTimeout. */
function tokenResponse(body: { access_token: string; refresh_token: string; expires_in: number }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ token_type: "bearer", ...body }),
    text: async () => JSON.stringify(body),
  };
}
function errorResponse(status: number, text = "err") {
  return { ok: false, status, json: async () => ({}), text: async () => text };
}

const FAR_FUTURE = () => String(Date.now() + 60 * 60 * 1000); // 1h ahead
const PAST = () => String(Date.now() - 1000); // already expired

beforeEach(() => {
  h = { rows: new Map(), fetch: vi.fn<MockFetch>() };
  // Reset the persistent mock fns' call history between tests.
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("getValidAccessToken — fresh path (no refresh)", () => {
  it("(a) returns the stored token without hitting the token endpoint when fresh", async () => {
    h.rows = makeStore({
      [QBO.accessToken]: "AT-fresh",
      [QBO.refreshToken]: "RT-1",
      [QBO.expiresAt]: FAR_FUTURE(),
    });
    const { getValidAccessToken } = await loadClient();
    const token = await getValidAccessToken("orgfresh");
    expect(token).toBe("AT-fresh");
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

describe("getValidAccessToken — single-flight coalescing (audit #10 layer 1)", () => {
  it("(b) two concurrent calls with an expired token do exactly ONE refresh; both resolve equal", async () => {
    h.rows = makeStore({
      [QBO.accessToken]: "AT-stale",
      [QBO.refreshToken]: "RT-1",
      [QBO.expiresAt]: PAST(),
    });
    // One slow refresh so both callers overlap on the in-flight promise.
    let resolveFetch!: (v: unknown) => void;
    const gate = new Promise((r) => (resolveFetch = r));
    h.fetch.mockImplementation(async () => {
      await gate;
      return tokenResponse({ access_token: "AT-new", refresh_token: "RT-2", expires_in: 3600 });
    });

    const { getValidAccessToken } = await loadClient();
    const p1 = getValidAccessToken("orgsingle");
    const p2 = getValidAccessToken("orgsingle");
    resolveFetch(undefined);
    const [a, b] = await Promise.all([p1, p2]);

    expect(a).toBe("AT-new");
    expect(b).toBe("AT-new");
    expect(h.fetch).toHaveBeenCalledTimes(1); // coalesced onto one refresh
    // CAS committed the new pair.
    expect(h.rows.get(QBO.accessToken)).toBe("AT-new");
    expect(h.rows.get(QBO.refreshToken)).toBe("RT-2");
  });
});

describe("getValidAccessToken — 400 retry on a meanwhile-rotated token (audit #10 layer 3)", () => {
  it("(c) first refresh 400s, stored refresh token CHANGED → retries with the new one, stores via CAS", async () => {
    h.rows = makeStore({
      [QBO.accessToken]: "AT-stale",
      [QBO.refreshToken]: "RT-old",
      [QBO.expiresAt]: PAST(),
    });
    let call = 0;
    h.fetch.mockImplementation(async (_url: string, init: { body: string }) => {
      call += 1;
      if (call === 1) {
        // Simulate another instance rotating the stored token between our read
        // and our refresh attempt, then Intuit 400ing our now-dead token.
        h.rows.set(QBO.refreshToken, "RT-rotated");
        return errorResponse(400, "invalid_grant");
      }
      // Second attempt must carry the freshly-stored token.
      expect(init.body).toContain("RT-rotated");
      return tokenResponse({ access_token: "AT-final", refresh_token: "RT-final", expires_in: 3600 });
    });

    const { getValidAccessToken } = await loadClient();
    const token = await getValidAccessToken("orgretry");

    expect(token).toBe("AT-final");
    expect(h.fetch).toHaveBeenCalledTimes(2);
    // CAS keyed on the rotated token succeeded and persisted the final pair.
    expect(h.rows.get(QBO.accessToken)).toBe("AT-final");
    expect(h.rows.get(QBO.refreshToken)).toBe("RT-final");
  });

  it("(d) 400 with UNCHANGED stored token → error propagates, no second refresh", async () => {
    h.rows = makeStore({
      [QBO.accessToken]: "AT-stale",
      [QBO.refreshToken]: "RT-dead",
      [QBO.expiresAt]: PAST(),
    });
    h.fetch.mockImplementation(async () => errorResponse(400, "invalid_grant"));

    const { getValidAccessToken } = await loadClient();
    await expect(getValidAccessToken("orgdead")).rejects.toThrow(/400/);
    expect(h.fetch).toHaveBeenCalledTimes(1); // no retry — token never changed
  });
});

describe("getValidAccessToken — CAS loss adopts the winner (audit #10 layer 2)", () => {
  it("(e) updateMany count 0 → writes nothing new, adopts the winner's fresh stored pair", async () => {
    h.rows = makeStore({
      [QBO.accessToken]: "AT-stale",
      [QBO.refreshToken]: "RT-1",
      [QBO.expiresAt]: PAST(),
    });
    // Our refresh succeeds at Intuit, but a concurrent (cross-instance) winner
    // rotated the stored refresh token AWAY from RT-1 before our CAS runs, so
    // updateMany matches 0 rows. The winner also left a FRESH pair behind.
    h.fetch.mockImplementation(async () => {
      h.rows.set(QBO.refreshToken, "RT-winner");
      h.rows.set(QBO.accessToken, "AT-winner");
      h.rows.set(QBO.expiresAt, FAR_FUTURE());
      return tokenResponse({ access_token: "AT-mine", refresh_token: "RT-mine", expires_in: 3600 });
    });

    const { getValidAccessToken } = await loadClient();
    const token = await getValidAccessToken("orgcas");

    // Returns the winner's token, NOT our own unstored one.
    expect(token).toBe("AT-winner");
    // Our losing pair was never persisted.
    expect(h.rows.get(QBO.accessToken)).toBe("AT-winner");
    expect(h.rows.get(QBO.refreshToken)).toBe("RT-winner");
    expect([...h.rows.values()]).not.toContain("AT-mine");
    expect([...h.rows.values()]).not.toContain("RT-mine");
  });
});
