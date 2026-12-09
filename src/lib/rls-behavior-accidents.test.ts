import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../tests/helpers/accident-db";

const OWNER_URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const APP_URL = process.env.RLS_APP_DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accrls_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const GUC = "app.current_org";

describe.skipIf(!OWNER_URL || !APP_URL)(
  "Accident and report history RLS behavior",
  () => {
    let owner: pg.Client;
    let app: pg.Client;
    let a: AccidentFixtureIds;
    let b: AccidentFixtureIds;
    const reportId = (label: string) => `${RUN}_${label}_report`;
    const docId = (label: string) => `${RUN}_${label}_doc`;
    const versionId = (label: string) => `${RUN}_${label}_version`;

    beforeAll(async () => {
      owner = new pg.Client({ connectionString: OWNER_URL });
      app = new pg.Client({ connectionString: APP_URL });
      await owner.connect();
      await app.connect();
      a = await seedAccidentFixture(owner, `${RUN}_a`);
      b = await seedAccidentFixture(owner, `${RUN}_b`);
      for (const [label, ids] of [
        ["a", a],
        ["b", b],
      ] as const) {
        await owner.query(
          `INSERT INTO "ComplianceDoc"
             (id,"orgId","subjectType","docClass",category,"updatedAt")
           VALUES ($1,$2,'Org','Filing','AccidentReport',now())`,
          [docId(label), ids.org]
        );
        await owner.query(
          `INSERT INTO "ComplianceDocVersion"
             (id,"orgId","docId","docClass","fileKey",filename)
           VALUES ($1,$2,$3,'Filing',$4,$5)`,
          [
            versionId(label),
            ids.org,
            docId(label),
            `documents/compliance-docs/${ids.org}/${label}.pdf`,
            `${label}.pdf`,
          ]
        );
        await owner.query(
          `INSERT INTO "AccidentPoliceReport"
             (id,"orgId","accidentId","docVersionId")
           VALUES ($1,$2,$3,$4)`,
          [reportId(label), ids.org, ids.accident, versionId(label)]
        );
      }
    });

    afterAll(async () => {
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      await teardownAccidentFixtures(owner, [a.org, b.org]);
      await Promise.all([app.end(), owner.end()]);
    });

    async function visibleIds(table: "Accident" | "AccidentPoliceReport") {
      const result = await app.query<{ id: string }>(
        `SELECT id FROM "${table}" WHERE id = ANY($1::text[]) ORDER BY id`,
        [
          table === "Accident"
            ? [a.accident, b.accident]
            : [reportId("a"), reportId("b")],
        ]
      );
      return result.rows.map((row) => row.id);
    }

    it("shows only the selected tenant's register row and report history", async () => {
      await app.query(`SELECT set_config($1, $2, false)`, [GUC, a.org]);
      await expect(visibleIds("Accident")).resolves.toEqual([a.accident]);
      await expect(visibleIds("AccidentPoliceReport")).resolves.toEqual([
        reportId("a"),
      ]);

      await app.query(`SELECT set_config($1, $2, false)`, [GUC, b.org]);
      await expect(visibleIds("Accident")).resolves.toEqual([b.accident]);
      await expect(visibleIds("AccidentPoliceReport")).resolves.toEqual([
        reportId("b"),
      ]);
    });

    it("fails closed when no tenant context is selected", async () => {
      await app.query(`SELECT set_config($1, '', false)`, [GUC]);
      await expect(visibleIds("Accident")).resolves.toEqual([]);
      await expect(visibleIds("AccidentPoliceReport")).resolves.toEqual([]);
    });

    it("allows same-tenant append/update operations but denies every retained-history erase", async () => {
      const appendedVersion = `${RUN}_a_version_2`;
      const appendedReport = `${RUN}_a_report_2`;
      await owner.query(
        `INSERT INTO "ComplianceDoc"
           (id,"orgId","subjectType","docClass",category,"archivedAt","updatedAt")
         VALUES ($1,$2,'Org','Filing','AccidentReport',now(),now())`,
        [docId("a_append"), a.org]
      );
      await owner.query(
        `INSERT INTO "ComplianceDocVersion"
           (id,"orgId","docId","docClass","fileKey",filename)
         VALUES ($1,$2,$3,'Filing',$4,'a-2.pdf')`,
        [
          appendedVersion,
          a.org,
          docId("a_append"),
          `documents/compliance-docs/${a.org}/a-2.pdf`,
        ]
      );
      await app.query(`SELECT set_config($1, $2, false)`, [GUC, a.org]);

      const updated = await app.query<{ id: string }>(
        `UPDATE "Accident" SET narrative = 'RLS update probe'
         WHERE id = $1 RETURNING id`,
        [a.accident]
      );
      expect(updated.rows).toEqual([{ id: a.accident }]);
      const inserted = await app.query<{ id: string }>(
        `INSERT INTO "AccidentPoliceReport"
           (id,"orgId","accidentId","docVersionId")
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [appendedReport, a.org, a.accident, appendedVersion]
      );
      expect(inserted.rows).toEqual([{ id: appendedReport }]);

      for (const attempt of [
        () =>
          app.query<{ id: string }>(
            `DELETE FROM "Accident" WHERE id = $1 RETURNING id`,
            [a.accident]
          ),
        () =>
          app.query<{ id: string }>(
            `UPDATE "AccidentPoliceReport"
             SET "attachedAt" = TIMESTAMP '2000-01-01 00:00:00'
             WHERE id = $1 RETURNING id`,
            [appendedReport]
          ),
        () =>
          app.query<{ id: string }>(
            `DELETE FROM "AccidentPoliceReport" WHERE id = $1 RETURNING id`,
            [appendedReport]
          ),
      ]) {
        try {
          const refused = await attempt();
          // A later broad GRANT can restore the SQL privilege, but without an
          // applicable RLS command policy PostgreSQL filters every target row.
          expect(refused.rows).toEqual([]);
        } catch (error) {
          // Long-lived databases also retain the migration's REVOKE defense.
          expect(error).toMatchObject({ code: "42501" });
        }
      }
      const retained = await owner.query<{
        accidentCount: string;
        reportCount: string;
        rewrittenCount: string;
      }>(
        `SELECT
           (SELECT count(*) FROM "Accident" WHERE id = $1)::text AS "accidentCount",
           (SELECT count(*) FROM "AccidentPoliceReport" WHERE id = $2)::text AS "reportCount",
           (SELECT count(*) FROM "AccidentPoliceReport"
             WHERE id = $2 AND "attachedAt" = TIMESTAMP '2000-01-01 00:00:00')::text
             AS "rewrittenCount"`,
        [a.accident, appendedReport]
      );
      expect(retained.rows[0]).toEqual({
        accidentCount: "1",
        reportCount: "1",
        rewrittenCount: "0",
      });
    });

    it("denies cross-tenant report-history insertion", async () => {
      await app.query(`SELECT set_config($1, $2, false)`, [GUC, a.org]);
      await expect(
        app.query(
          `INSERT INTO "AccidentPoliceReport"
             (id,"orgId","accidentId","docVersionId")
           VALUES ($1,$2,$3,$4)`,
          [`${RUN}_cross_report`, b.org, b.accident, versionId("b")]
        )
      ).rejects.toMatchObject({ code: "42501" });
    });
  }
);
