import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import {
  addVersionToSlot,
  archiveSlot,
  restoreSlot,
  upsertSlotAndVersion,
} from "./write";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `compinternal_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ORG = `${RUN}_org`;
const input = {
  subject: { type: "Org" as const },
  category: "AccidentReport",
  fields: { filename: "report.pdf" },
  fileKey: `documents/compliance-docs/${ORG}/report.pdf`,
  recordedByEmail: "admin@example.test",
};

describe.skipIf(!URL)("internal compliance filing is writer-enforced", () => {
  let owner: pg.Client;
  let docId = "";

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    await owner.query(
      `INSERT INTO "Organization" (id,name,"updatedAt") VALUES ($1,$2,now())`,
      [ORG, `Internal filing ${RUN}`]
    );
  });

  afterAll(async () => {
    await owner.query(`DELETE FROM "ComplianceAlertSent" WHERE "orgId" = $1`, [ORG]);
    await owner.query(`DELETE FROM "ComplianceDocVersion" WHERE "orgId" = $1`, [ORG]);
    await owner.query(`DELETE FROM "ComplianceDoc" WHERE "orgId" = $1`, [ORG]);
    await owner.query(`DELETE FROM "Organization" WHERE id = $1`, [ORG]);
    await owner.end();
  });

  it("generic upsert refuses before creating a slot", async () => {
    const result = await withOrg(ORG, (tx) =>
      upsertSlotAndVersion(tx, ORG, input)
    );
    expect(result).toMatchObject({
      ok: false,
      refusal: { code: "category-internal", status: 422 },
    });
    const count = await owner.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "ComplianceDoc" WHERE "orgId" = $1`,
      [ORG]
    );
    expect(count.rows[0].count).toBe(0);
  });

  it("the owning path can write a Filing with no invented dates", async () => {
    const result = await withOrg(ORG, (tx) =>
      upsertSlotAndVersion(tx, ORG, { ...input, allowInternal: true })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.refusal.code);
    docId = result.doc.id;
    expect(result.version).toMatchObject({
      docClass: "Filing",
      expiresOn: null,
      fileKey: input.fileKey,
    });
  });

  it("generic add-version/archive/restore doors all refuse", async () => {
    const add = await withOrg(ORG, (tx) =>
      addVersionToSlot(tx, ORG, {
        docId,
        fields: { filename: "generic.pdf" },
        fileKey: `documents/compliance-docs/${ORG}/generic.pdf`,
        recordedByEmail: "admin@example.test",
      })
    );
    expect(add).toMatchObject({
      ok: false,
      refusal: { code: "category-internal", status: 422 },
    });
    const archive = await withOrg(ORG, (tx) => archiveSlot(tx, ORG, docId));
    expect(archive).toMatchObject({
      ok: false,
      refusal: { code: "category-internal", status: 422 },
    });
    await owner.query(
      `UPDATE "ComplianceDoc" SET "archivedAt" = now() WHERE id = $1`,
      [docId]
    );
    const restore = await withOrg(ORG, (tx) => restoreSlot(tx, ORG, docId));
    expect(restore).toMatchObject({
      ok: false,
      refusal: { code: "category-internal", status: 422 },
    });
  });
});
