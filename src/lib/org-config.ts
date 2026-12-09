/**
 * Per-ORG config/secret helpers — the OrgConfig analogue of the global
 * `config.ts` (which serves the shared AppConfig table). Where AppConfig holds
 * platform-wide secrets (bot token, AI keys), OrgConfig holds per-tenant
 * secrets — most importantly each org's own QuickBooks OAuth tokens. Keys are
 * scoped by orgId via the @@unique([orgId, key]) constraint so two tenants can
 * hold the same key with different values and never read each other's.
 */
import { withOrg } from "./with-org";

// OrgConfig is RLS-governed (P3). Each helper opens its OWN short withOrg tx so
// it works under the rls_app non-bypass role. We DON'T thread a caller tx here:
// the only callers are in the QBO flow (qbo/client.ts), which interleaves these
// DB reads/writes with network fetch() to Intuit — a withOrg interactive tx must
// never stay open across a fetch (it pins a pooled connection). Short self-scoped
// txns keep the QBO client unchanged and never span the network call.

/** Read one per-org config value. Returns null if unset for this org. */
export async function getOrgConfig(orgId: string, key: string): Promise<string | null> {
  return withOrg(orgId, async (tx) => {
    const config = await tx.orgConfig.findUnique({
      where: { orgId_key: { orgId, key } },
    });
    return config ? config.value : null;
  });
}

/** Upsert one per-org config value. Defaults to secret (tokens are secrets). */
export async function setOrgConfig(
  orgId: string,
  key: string,
  value: string,
  isSecret: boolean = true
) {
  return withOrg(orgId, (tx) =>
    tx.orgConfig.upsert({
      where: { orgId_key: { orgId, key } },
      update: { value, isSecret },
      create: { orgId, key, value, isSecret },
    })
  );
}

/**
 * Upsert SEVERAL per-org config rows in ONE withOrg tx (audit #20): the QBO
 * token triple (access/refresh/expiry) must commit together — three separate
 * txns could interleave with a concurrent refresh or die mid-sequence and
 * persist a mismatched (token, expiry) pair, which getValidAccessToken then
 * trusts. Plain upserts only; the header rule stands — no network inside.
 */
export async function setOrgConfigMany(
  orgId: string,
  entries: { key: string; value: string; isSecret?: boolean }[]
): Promise<void> {
  await withOrg(orgId, async (tx) => {
    for (const e of entries) {
      await tx.orgConfig.upsert({
        where: { orgId_key: { orgId, key: e.key } },
        update: { value: e.value, isSecret: e.isSecret ?? true },
        create: { orgId, key: e.key, value: e.value, isSecret: e.isSecret ?? true },
      });
    }
  });
}

/**
 * List an org's config keys WITHOUT their secret values (mirrors getAllConfigs).
 * Only the key + isSecret + updatedAt are returned so this can safely back a
 * settings UI without leaking tokens.
 */
export async function getOrgConfigs(orgId: string) {
  return withOrg(orgId, (tx) =>
    tx.orgConfig.findMany({
      where: { orgId },
      select: { key: true, isSecret: true, updatedAt: true },
    })
  );
}

/**
 * Read one per-org config ROW (value + updatedAt), or null if unset. Distinct
 * from getOrgConfig, which returns the value only — the QBO status endpoint
 * needs updatedAt as the "connected at" timestamp (the realmId row's write
 * time) and there is no other place that stamp lives.
 */
export async function getOrgConfigRow(
  orgId: string,
  key: string
): Promise<{ value: string; updatedAt: Date } | null> {
  return withOrg(orgId, async (tx) => {
    const row = await tx.orgConfig.findUnique({
      where: { orgId_key: { orgId, key } },
      select: { value: true, updatedAt: true },
    });
    return row;
  });
}
