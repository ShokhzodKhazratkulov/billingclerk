/**
 * realmIdOwner — the audit #40 claim check that a QuickBooks company (realmId)
 * is bound to at most ONE BillingClerk org. It is RLS-correct by construction:
 * OrgConfig is RLS-governed, so it enumerates orgs from the NON-governed
 * Organization table and reads each org's realmId row inside that org's withOrg
 * tx (a bare cross-tenant orgConfig read under rls_app would see 0 rows and make
 * the guard inert). These tests mock those two seams and assert the lookup +
 * short-circuit semantics the callback relies on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory substrate: orgId -> realmId (null = connected-but-unset is modeled
// as absence). Both mocked seams read from it.
let orgRealms: Map<string, string | null>;

vi.mock("@/lib/db", () => ({
  default: {
    organization: {
      findMany: vi.fn(async () =>
        [...orgRealms.keys()].map((id) => ({ id }))
      ),
    },
  },
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (orgId: string, fn: (tx: unknown) => Promise<unknown>) => {
    const tx = {
      orgConfig: {
        findUnique: vi.fn(async () => {
          const value = orgRealms.get(orgId);
          return value ? { value } : null;
        }),
      },
    };
    return fn(tx);
  }),
}));

beforeEach(() => {
  vi.resetModules();
  orgRealms = new Map();
});

async function loadRealmIdOwner() {
  const mod = await import("./client");
  return mod.realmIdOwner;
}

describe("realmIdOwner", () => {
  it("returns null when no org has claimed the realmId", async () => {
    orgRealms.set("org-a", "realm-111");
    orgRealms.set("org-b", null);
    const realmIdOwner = await loadRealmIdOwner();
    expect(await realmIdOwner("realm-999")).toBeNull();
  });

  it("returns the owning org when a DIFFERENT org holds the realmId", async () => {
    orgRealms.set("org-a", "realm-111");
    orgRealms.set("org-b", "realm-222");
    const realmIdOwner = await loadRealmIdOwner();
    expect(await realmIdOwner("realm-222")).toBe("org-b");
  });

  it("returns the SAME org for its own realmId (re-connect must be allowed)", async () => {
    orgRealms.set("org-a", "realm-111");
    const realmIdOwner = await loadRealmIdOwner();
    // Caller compares this to the connecting org in JS; equal → allowed.
    expect(await realmIdOwner("realm-111")).toBe("org-a");
  });

  it("skips orgs with no realmId row (connected-but-unset never false-matches)", async () => {
    orgRealms.set("org-a", null);
    orgRealms.set("org-b", null);
    const realmIdOwner = await loadRealmIdOwner();
    expect(await realmIdOwner("realm-111")).toBeNull();
  });
});
