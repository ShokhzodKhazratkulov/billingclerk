import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * §5.3 layer 3 — the docClass<->date shape rules as DATABASE CHECKs,
 * unskippable by any future writer including raw SQL (unlike the plan's
 * app-only "enforce in write.ts, assert in a db test" path, :262-263).
 *
 * L1-F1/A2/A3: expiry on an Agreement is OPTIONAL, never forbidden — the
 * `agreement_shape_check` this file originally pinned was DELETED (a
 * time-boxed Clearinghouse limited-query consent legitimately carries an
 * expiresOn). Its symmetric twin, `agreement_signed_check`, requires an
 * Agreement to carry a SIGNED date instead (E6/A3).
 *
 * Also proves the docClass-carrying FK: an inserted version whose docClass
 * disagrees with its parent slot is refused at the FK, not merely by app code.
 */
const URL = process.env.DATABASE_URL;
const RUN = `cer-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;

describe.skipIf(!URL)("ComplianceDocVersion — date-shape CHECKs and the docClass FK (§5.3)", () => {
  let pool: pg.Pool;
  let documentDocId: string;
  let agreementDocId: string;
  let agreementDocId2: string;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    pool.on("connect", (client) => {
      void client.query(`SET app.current_org = '${ORG_ID}'`);
    });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `CER ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_ID, ORG_ID, `Driver ${RUN}`]
    );
    documentDocId = `doc-${RUN}`;
    agreementDocId = `agr-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Document','CDL',now())`,
      [documentDocId, ORG_ID, DRIVER_ID]
    );
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Agreement','W9',now())`,
      [agreementDocId, ORG_ID, DRIVER_ID]
    );
    // A SECOND agreement slot: the "legal shapes" test needs its own CURRENT
    // version and must not collide with the one the ACCEPTED-with-expiresOn
    // test above already planted on agreementDocId.
    agreementDocId2 = `agr2-${RUN}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","docClass","category","updatedAt")
       VALUES ($1,$2,'Driver',$3,'Agreement','HosAgreement',now())`,
      [agreementDocId2, ORG_ID, DRIVER_ID]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("a docClass='Document' version with NULL expiresOn raises 23514 on ComplianceDocVersion_expiry_required_check", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
         VALUES ($1,$2,$3,'Document', NULL)`,
        [`v1-${RUN}`, ORG_ID, documentDocId]
      )
    ).rejects.toThrow(/ComplianceDocVersion_expiry_required_check/);
  });

  it("a docClass='Agreement' version WITH expiresOn set is ACCEPTED (L1-F1 — expiry on an Agreement is optional, not forbidden)", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","signedOn","expiresOn")
         VALUES ($1,$2,$3,'Agreement', now(), now() + interval '1 year')`,
        [`v2-${RUN}`, ORG_ID, agreementDocId]
      )
    ).resolves.toBeDefined();
  });

  it("a docClass='Agreement' version WITHOUT signedOn raises 23514 on ComplianceDocVersion_agreement_signed_check (A3/L4-F2)", async () => {
    // R2-10/test-honesty F8: this MUST run on a slot with NO current version
    // of its own (agreementDocId2, not agreementDocId) — agreementDocId
    // already carries v2 (current) from the test above, so a version reusing
    // that docId would ALSO collide with ComplianceDocVersion_doc_current_key
    // on the same INSERT. Postgres does not guarantee which constraint a
    // multi-violating INSERT reports first, so dropping
    // agreement_signed_check on the OLD fixture could still redden this test
    // for the WRONG reason (the unrelated unique key) — "wrong reason, right
    // colour". agreementDocId2 has zero rows until the "legal shapes" test
    // below plants its own (signed) version, so this failed insert cannot
    // collide with anything but the ONE constraint under test.
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","signedOn","expiresOn")
         VALUES ($1,$2,$3,'Agreement', NULL, NULL)`,
        [`v2b-${RUN}`, ORG_ID, agreementDocId2]
      )
    ).rejects.toThrow(/ComplianceDocVersion_agreement_signed_check/);
  });

  it("a version whose docClass disagrees with its parent slot raises 23503 on the docClass-carrying FK", async () => {
    // documentDocId's slot is docClass='Document'; inserting a version that
    // CLAIMS 'Agreement' for the SAME docId cannot satisfy
    // ComplianceDocVersion_orgId_docId_docClass_fkey (which requires
    // (orgId, docId, docClass) to match a real ComplianceDoc row). signedOn is
    // supplied so agreement_signed_check does not fire FIRST and mask the FK
    // violation this test is actually about.
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","signedOn","expiresOn")
         VALUES ($1,$2,$3,'Agreement', now(), NULL)`,
        [`v3-${RUN}`, ORG_ID, documentDocId]
      )
    ).rejects.toThrow(/ComplianceDocVersion_orgId_docId_docClass_fkey/);
  });

  it("the legal shapes both succeed: a Document with expiresOn, a signed Agreement without one", async () => {
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
         VALUES ($1,$2,$3,'Document', now() + interval '1 year')`,
        [`v4-${RUN}`, ORG_ID, documentDocId]
      )
    ).resolves.toBeDefined();
    await expect(
      pool.query(
        `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","signedOn","expiresOn")
         VALUES ($1,$2,$3,'Agreement', now(), NULL)`,
        [`v5-${RUN}`, ORG_ID, agreementDocId2]
      )
    ).resolves.toBeDefined();
  });
});
