import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * RLS BEHAVIOR proof for the compliance document spine (FND-1) —
 * ComplianceDoc and ComplianceDocVersion. Modeled on rls-behavior-fleet.test.ts.
 *
 * The companion rls-ddl-compliance.test.ts proves the policies are DECLARED
 * as written, from the catalog. This file proves they FILTER, by driving the
 * real NOBYPASSRLS app role (rls_app) at real rows in two orgs.
 *
 * Why both directions and both verbs:
 *   - rls-coverage.test.ts runs as the DB owner, which BYPASSES RLS — it can
 *     never observe filtering at all.
 *   - A policy with a correct USING and a missing/wrong WITH CHECK reads
 *     safely and writes wrongly: test 3 (INSERT rejected) is what catches
 *     that specifically.
 *   - C-1 instance 3: a bare query under RLS with NO GUC set returns ZERO
 *     rows rather than erroring — test 5 pins that so a future "helpful"
 *     default-org fallback in the policy would fail loudly, not leak.
 *
 * GATING: both URLs — this suite genuinely opens both connections. Skips
 * cleanly when RLS_APP_DATABASE_URL is unset so a DB-less or owner-only
 * pipeline is never blocked.
 */
const OWNER_URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");

const RUN = `compliance_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG_A = `${RUN}_a`;
const ORG_B = `${RUN}_b`;
const DRIVER_A = `${RUN}_driver_a`;
const DRIVER_B = `${RUN}_driver_b`;
const DOC_A = `${RUN}_doc_a`;
const DOC_B = `${RUN}_doc_b`;
const VERSION_A = `${RUN}_version_a`;
const VERSION_B = `${RUN}_version_b`;
// FND-2 (spec §8.14): the alert sent-marker rides the same RLS proof.
const MARKER_A = `${RUN}_marker_a`;
const MARKER_B = `${RUN}_marker_b`;

const GUC = "app.current_org"; // same key withOrg() sets via set_config

describe.skipIf(!APP_URL || !OWNER_URL)(
  "RLS behavior — compliance documents are visible only to their own org",
  () => {
    let owner: pg.Client;
    let app: pg.Client;

    const setOrg = (org: string) => app.query(`SELECT set_config($1, $2, false)`, [GUC, org]);

    beforeAll(async () => {
      owner = new pg.Client({ connectionString: OWNER_URL });
      app = new pg.Client({ connectionString: APP_URL });
      await owner.connect();
      await app.connect();

      for (const [org, driver, doc, version] of [
        [ORG_A, DRIVER_A, DOC_A, VERSION_A],
        [ORG_B, DRIVER_B, DOC_B, VERSION_B],
      ] as const) {
        await owner.query(
          `INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, $2, now())`,
          [org, `RLS compliance ${org}`]
        );
        await owner.query(
          `INSERT INTO "Driver" (id, "orgId", name, "updatedAt") VALUES ($1, $2, $3, now())`,
          [driver, org, `Driver ${org}`]
        );
        await owner.query(
          `INSERT INTO "ComplianceDoc"
             (id, "orgId", "subjectType", "driverId", "docClass", category, "updatedAt")
           VALUES ($1, $2, 'Driver', $3, 'Document', 'CDL', now())`,
          [doc, org, driver]
        );
        await owner.query(
          `INSERT INTO "ComplianceDocVersion" (id, "orgId", "docId", "docClass", "expiresOn")
           VALUES ($1, $2, $3, 'Document', now() + interval '1 year')`,
          [version, org, doc]
        );
      }
      await owner.query(
        `INSERT INTO "ComplianceAlertSent" (id, "orgId", "docVersionId", "leadDays") VALUES ($1, $2, $3, 45)`,
        [MARKER_A, ORG_A, VERSION_A]
      );
      await owner.query(
        `INSERT INTO "ComplianceAlertSent" (id, "orgId", "docVersionId", "leadDays") VALUES ($1, $2, $3, 45)`,
        [MARKER_B, ORG_B, VERSION_B]
      );
    });

    afterAll(async () => {
      // The orgId FK is ON DELETE CASCADE for both compliance tables, so they
      // go with the orgs. Drivers are RESTRICT-protected by ComplianceDoc, so
      // deleting the org (which cascades to ComplianceDoc first) is required
      // before the driver row would otherwise block — org delete cascades to
      // everything in one statement, so no manual ordering is needed here.
      await owner?.query(`DELETE FROM "Organization" WHERE id = ANY($1)`, [[ORG_A, ORG_B]]);
      await owner?.end();
      await app?.end();
    });

    it("org A's session sees only org A's compliance doc and version", async () => {
      await setOrg(ORG_A);
      const docs = await app.query<{ id: string }>(`SELECT id FROM "ComplianceDoc"`);
      expect(docs.rows.map((r) => r.id)).toEqual([DOC_A]);
      const versions = await app.query<{ id: string }>(`SELECT id FROM "ComplianceDocVersion"`);
      expect(versions.rows.map((r) => r.id)).toEqual([VERSION_A]);
    });

    it("org B's session sees only org B's compliance doc and version", async () => {
      await setOrg(ORG_B);
      const docs = await app.query<{ id: string }>(`SELECT id FROM "ComplianceDoc"`);
      expect(docs.rows.map((r) => r.id)).toEqual([DOC_B]);
      const versions = await app.query<{ id: string }>(`SELECT id FROM "ComplianceDocVersion"`);
      expect(versions.rows.map((r) => r.id)).toEqual([VERSION_B]);
    });

    it("an explicit lookup of the other org's row returns nothing, not a filtered row", async () => {
      await setOrg(ORG_A);
      const doc = await app.query(`SELECT id FROM "ComplianceDoc" WHERE id = $1`, [DOC_B]);
      expect(doc.rowCount).toBe(0);
      const version = await app.query(`SELECT id FROM "ComplianceDocVersion" WHERE id = $1`, [VERSION_B]);
      expect(version.rowCount).toBe(0);
    });

    it("a SAME-org INSERT resolves — proves the GRANT and WITH CHECK together, not merely that cross-org is rejected (E5/L1-F2)", async () => {
      // A missing table GRANT and a correctly-scoped WITH CHECK are both
      // "the cross-org INSERT is rejected" from the outside — 42501 is
      // insufficient_privilege either way. This is the other half: an
      // in-org write must actually SUCCEED, so a missing/misconfigured
      // GRANT on either table cannot hide behind the rejection tests below.
      await setOrg(ORG_A);
      const docId = `${RUN}_same_org_doc`;
      // A fully VALID row (catalog_check needs a real (subjectType, category,
      // docClass) triple) so this proves the whole path — GRANT, WITH CHECK,
      // and every other CHECK constraint — actually lets an in-org write
      // through, not merely that a cross-org one is rejected.
      await expect(
        app.query(
          `INSERT INTO "ComplianceDoc" (id, "orgId", "subjectType", "category", "docClass", "updatedAt")
           VALUES ($1, $2, 'Org', 'Other', 'Filing', now())`,
          [docId, ORG_A]
        )
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        app.query(
          // docClass 'Filing' to match the parent slot's docClass — the FK
          // (ComplianceDocVersion_orgId_docId_docClass_fkey) requires it.
          // Dates stay LEGAL on a Filing (catalog.ts's own COMPLIANCE_DOC_
          // CLASSES comment), so expiresOn is still meaningful here.
          `INSERT INTO "ComplianceDocVersion" (id, "orgId", "docId", "docClass", "expiresOn")
           VALUES ($1, $2, $3, 'Filing', now() + interval '1 year')`,
          [`${RUN}_same_org_version`, ORG_A, docId]
        )
      ).resolves.toMatchObject({ rowCount: 1 });
    });

    it("WITH CHECK rejects an INSERT attributed to another org", async () => {
      await setOrg(ORG_A);
      await expect(
        app.query(
          `INSERT INTO "ComplianceDoc" (id, "orgId", "subjectType", "updatedAt")
           VALUES ($1, $2, 'Org', now())`,
          [`${RUN}_smuggled`, ORG_B]
        )
      ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });

      await expect(
        app.query(
          `INSERT INTO "ComplianceDocVersion" (id, "orgId", "docId", "docClass")
           VALUES ($1, $2, $3, 'Document')`,
          [`${RUN}_smuggled_v`, ORG_B, DOC_B]
        )
      ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });
    });

    it("an UPDATE aimed at the other org's row affects zero rows", async () => {
      await setOrg(ORG_A);
      const res = await app.query(`UPDATE "ComplianceDoc" SET "archivedAt" = now() WHERE id = $1`, [
        DOC_B,
      ]);
      expect(res.rowCount).toBe(0);

      const check = await owner.query<{ archivedAt: string | null }>(
        `SELECT "archivedAt" FROM "ComplianceDoc" WHERE id = $1`,
        [DOC_B]
      );
      expect(check.rows[0].archivedAt).toBeNull();
    });

    it("with NO org GUC set, both tables return zero rows", async () => {
      // C-1 instance 3: a bare query under RLS with no GUC sees nothing and
      // does not raise. A policy rewritten to fall back to some default org
      // would leak here and pass every other test in this file.
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      const docs = await app.query(`SELECT id FROM "ComplianceDoc"`);
      expect(docs.rowCount).toBe(0);
      const versions = await app.query(`SELECT id FROM "ComplianceDocVersion"`);
      expect(versions.rowCount).toBe(0);
    });

    // FND-2 (spec §8.14): ComplianceAlertSent's own isolation proof.
    it("org A's session sees only its own alert marker", async () => {
      await setOrg(ORG_A);
      const rows = await app.query<{ id: string }>(`SELECT id FROM "ComplianceAlertSent"`);
      expect(rows.rows.map((r) => r.id)).toEqual([MARKER_A]);
    });

    it("org B's session sees only its own alert marker", async () => {
      await setOrg(ORG_B);
      const rows = await app.query<{ id: string }>(`SELECT id FROM "ComplianceAlertSent"`);
      expect(rows.rows.map((r) => r.id)).toEqual([MARKER_B]);
    });

    it("WITH CHECK rejects an alert-marker INSERT attributed to another org", async () => {
      await setOrg(ORG_A);
      await expect(
        app.query(
          `INSERT INTO "ComplianceAlertSent" (id, "orgId", "docVersionId", "leadDays") VALUES ($1, $2, $3, 30)`,
          [`${RUN}_marker_smuggled`, ORG_B, VERSION_B]
        )
      ).rejects.toMatchObject({ code: "42501", message: expect.stringMatching(/row-level security/i) });
    });

    it("with NO org GUC set, ComplianceAlertSent returns zero rows too", async () => {
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      const rows = await app.query(`SELECT id FROM "ComplianceAlertSent"`);
      expect(rows.rowCount).toBe(0);
    });
  }
);
