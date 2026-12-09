import { describe, it, expect, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS coverage guardrail (P3). Asserts that every tenant table — any table with
 * an `orgId` column — has FORCE ROW LEVEL SECURITY enabled and a tenant_isolation
 * policy. Without this, a future migration that adds a new orgId-bearing table
 * would silently ship with RLS OFF: under the rls_app role it'd be fully readable
 * across all tenants (a cross-tenant leak that no other test would catch).
 *
 * Needs a live DB connection. Skips cleanly when DATABASE_URL is unset (e.g. a CI
 * job with no DB) so it never blocks a DB-less pipeline — run it where the DB is
 * reachable (locally with .env.local, or a CI step with the secret wired).
 *
 * Bootstrap/auth tables are intentionally EXCLUDED from RLS (they're read to
 * resolve the org BEFORE a GUC can be set, or are pre-auth) and so are exempt
 * here. Keep this list in sync with the migration's exclusion rationale.
 */
const BOOTSTRAP_EXEMPT = new Set([
  "Organization",
  "UserOrganization",
  "Invitation",
  "TelegramUser",
  // Resolved BY TOKEN before any org/GUC exists (public /inspect link — the
  // Invitation chicken-and-egg); security = 32-byte token entropy (eBOL v1).
  "InspectionToken",
  // Driver TMA (S1): resolved BY TOKEN in the bot's /start handler before the
  // sender's org is known (the token IS what establishes it); 32-byte entropy,
  // org-side routes filter by orgId post-verify. Same chicken-and-egg as above.
  "DriverInviteToken",
  // Gmail Pub/Sub supplies only an email address before app.current_org exists.
  // This table contains HMAC(address) + opaque target IDs only, has no direct
  // runtime grants, and is exposed solely through an exact SECURITY DEFINER
  // resolver. The selected connection is re-read under withOrg immediately.
  "GmailPushRoute",
  // MCP bearer requests have no active-org cookie/GUC. This row is the narrow
  // identity map that establishes orgId before withOrg can set RLS context;
  // membership is re-read immediately on every call. Chicken-and-egg bootstrap.
  "McpGrant",
]);

/**
 * Every base table in `public` that does NOT have an `orgId` column must be
 * named here, with a comment justifying why it is legitimately global/shared
 * rather than tenant-owned. This closes the hole in the orgId-driven guard
 * above: that guard's own query (`WHERE c.column_name = 'orgId'`) can never
 * SEE a table that lacks an orgId column, so a future migration that adds a
 * new table without one — say a vendor-created checkpoint table meant to be
 * tenant-scoped but missing the column by mistake — would pass by never being
 * looked at. This test enumerates ALL base tables and forces every un-tenanted
 * one to be a conscious, justified entry instead of an invisible default.
 */
const UNTENANTED_ALLOWLIST = new Set<string>([
  // Prisma's own migration ledger — framework bookkeeping, not app data.
  "_prisma_migrations",

  // The org table itself has no orgId column (it IS the org). The
  // org↔user relationship is 1:many via UserOrganization, so Organization
  // is also in BOOTSTRAP_EXEMPT above (resolved before a GUC can be set).
  "Organization",

  // better-auth identity tables. A User can belong to many orgs
  // (UserOrganization is the tenant join table); the identity/session/
  // credential rows themselves are intentionally global, not per-org.
  "User",
  "Session",
  "Account",
  "Verification",

  // better-auth MCP/OIDC dynamic client registration + tokens. Global
  // OAuth-client and credential tables keyed by userId, not orgId — the
  // tenant binding lives one hop away on McpGrant, which already carries
  // orgId and is itself bootstrap-exempt above (chicken-and-egg: the grant
  // is what establishes orgId before withOrg can run).
  "OauthApplication",
  "OauthAccessToken",
  "OauthConsent",
  // Replay-detection row for McpGrant's authorization-code exchange. Keyed
  // by mcpGrantId, not orgId — same McpGrant bootstrap chain as above.
  "McpAuthorizationCode",

  // Global platform config (key/value store, often secrets) read before any
  // org context exists. Write access is platform-admin gated at the route
  // layer, not per-tenant RLS (see docs/DEFECT_LOG.md C-6, instance A3).
  "AppConfig",

  // Singleton HMAC key for the Gmail Pub/Sub push-routing index. One row,
  // CSPRNG-generated at migration time; readable only by a SECURITY DEFINER
  // routing function, no direct runtime grants, no tenant data.
  "GmailPushRoutingKey",

  // Shared geography cache (lane origin/destination -> driving miles). A
  // Chicago->Detroit lane is the same distance for every tenant, so it is
  // deliberately NOT org-scoped — see the model's own docstring in
  // prisma/schema.prisma.
  "LaneDistance",
]);

const DB_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

describe.skipIf(!DB_URL)("RLS coverage — every orgId table is force-RLS + policied", () => {
  const pool = new pg.Pool({ connectionString: DB_URL });
  afterAll(async () => {
    await pool.end();
  });

  it("every table with an orgId column has FORCE RLS + a tenant_isolation policy", async () => {
    // All base tables in public that have an "orgId" column.
    const orgTables = await pool.query<{ table_name: string }>(`
      SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'orgId'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name;
    `);

    const governed = orgTables.rows
      .map((r) => r.table_name)
      .filter((name) => !BOOTSTRAP_EXEMPT.has(name));

    // Sanity: the known governed tables must be present (catches a renamed/
    // dropped table silently removing coverage).
    expect(governed).toEqual(
      expect.arrayContaining([
        "Load",
        "Financials",
        "Driver",
        "IngestionLog",
        "IngestionJob",
        "AuditLog",
        "OrgConfig",
        "LoadInspection",
        "InspectionPhoto",
        "InspectionDamage",
        "LoadCheckin",
        "Order",
        "Vehicle",
        "OrderFinancials",
        "LoadCompensation",
        "StopExperienceFeedback",
        "TripExperienceEvent",
        "TripOpportunityWatch",
        "TripOpportunityAlert",
        "TripPlanningCandidate",
        "TripPlanningCandidateCommand",
        "GmailCustomerUpdatePolicy",
        "GmailCustomerUpdateDelivery",
        "OperationsConversation",
        "OperationsMessage",
        // Web operations inbox: the PER-USER read cursor. Tenant-owned and NOT
        // bootstrap-exempt — it is only ever read inside a withOrg tx.
        "OperationsConversationRead",
        "MobileDevice",
        "MobilePushReceipt",
        "DriverLocationShare",
        "LoadException",
        // R2 fix: the AR unattended-send authorization. Tenant-owned and NOT
        // bootstrap-exempt — nothing about it is read before the org is known.
        "ArSendAuthorization",
        // Recall fix F3: the learned payer-name → Customer aliases. Read only inside a
        // withOrg tx (the matcher/intake resolution), so it is tenant-owned and NOT
        // bootstrap-exempt. An unpoliced alias table would let one tenant's payer name
        // resolve to another tenant's customer.
        "CustomerPayerAlias",
        // FND-2 (spec §8.14): the compliance alert sent-marker. Tenant-owned
        // (an org's own alert history), never read before the org is known.
        "ComplianceAlertSent",
        // SAF-6 register evidence and its complete report-version history.
        "Accident",
        "AccidentPoliceReport",
        // ACC-1 retained cash ledger and its multi-invoice remittance header.
        "InvoicePayment",
        "RemittanceBatch",
        // ACC-6 approved/billable load accessorial ledger.
        "LoadAccessorial",
        // ACC-5 factor master and its invoice assignment target.
        "Factor",
      ])
    );

    const failures: string[] = [];
    for (const table of governed) {
      const rls = await pool.query<{ relforcerowsecurity: boolean }>(
        `SELECT relforcerowsecurity FROM pg_class WHERE relname = $1`,
        [table]
      );
      const forced = rls.rows[0]?.relforcerowsecurity === true;
      const pol = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_policies
         WHERE schemaname = 'public' AND tablename = $1 AND policyname = 'tenant_isolation'`,
        [table]
      );
      const hasPolicy = (pol.rows[0]?.n ?? 0) > 0;
      if (!forced || !hasPolicy) {
        failures.push(
          `${table}: forceRLS=${forced}, tenant_isolation policy=${hasPolicy}`
        );
      }
    }

    expect(failures, `governed tables missing RLS coverage:\n${failures.join("\n")}`).toEqual([]);
  });

  it("every un-tenanted base table (no orgId column) is explicitly allowlisted", async () => {
    // ALL base tables in public — not filtered by orgId, unlike the query above.
    // table_type = 'BASE TABLE' excludes views (C-1: information_schema also
    // returns VIEW rows, which have no RLS/orgId story of their own) and, on
    // this schema, temp tables (which would report 'LOCAL TEMPORARY'). This
    // project has no partitioned tables today; if one is ever added, Postgres
    // reports both the partitioned parent and its child partitions as 'BASE
    // TABLE' in information_schema, so a partition lacking orgId would also
    // need to be justified here — there's nothing to special-case yet.
    const allTables = await pool.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    const orgColumns = await pool.query<{ table_name: string }>(`
      SELECT DISTINCT c.table_name
      FROM information_schema.columns c
      WHERE c.table_schema = 'public'
        AND c.column_name = 'orgId';
    `);
    const hasOrgId = new Set(orgColumns.rows.map((r) => r.table_name));

    const allTableNames = allTables.rows.map((r) => r.table_name);
    const untenanted = allTableNames.filter((name) => !hasOrgId.has(name));

    const unlisted = untenanted.filter((name) => !UNTENANTED_ALLOWLIST.has(name));
    expect(
      unlisted,
      `un-tenanted table(s) found with no orgId column that are NOT on ` +
        `UNTENANTED_ALLOWLIST (src/lib/rls-coverage.test.ts). Every base table ` +
        `without an orgId column must either (a) get an orgId column + FORCE RLS ` +
        `+ a tenant_isolation policy, or (b) be consciously added to ` +
        `UNTENANTED_ALLOWLIST with a comment justifying why it is legitimately ` +
        `global/shared rather than tenant-owned:\n${unlisted.join("\n")}`
    ).toEqual([]);

    // Keep the allowlist honest: an entry naming a table that no longer
    // exists (renamed/dropped) must be removed, not left to rot.
    const existingTableNames = new Set(allTableNames);
    const stale = [...UNTENANTED_ALLOWLIST].filter((name) => !existingTableNames.has(name));
    expect(
      stale,
      `UNTENANTED_ALLOWLIST (src/lib/rls-coverage.test.ts) has stale entries ` +
        `naming tables that no longer exist as base tables in public — remove ` +
        `them:\n${stale.join("\n")}`
    ).toEqual([]);
  });
});
