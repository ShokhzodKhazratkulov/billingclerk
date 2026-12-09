import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * §8.7 — THE panel's FND-2 target: the C-87 re-arm proof end to end
 * (docs/DEFECT_LOG.md:3290). "When a driver renews their medical card, the
 * renewal's expiry must announce." Keyed on (orgId, docId, leadDays), the
 * renewed card would INHERIT the old card's marker and never re-announce —
 * step 5 below is the exact place that would return false instead of true.
 *
 * Through the REAL route for the renewal (POST [id]/versions, so
 * supersession is write.ts's own STEP 5, not a hand-rolled UPDATE) and a
 * REAL Prisma client (adapter-pg, same pattern as
 * compliance-supersede.concurrency.db.test.ts) for markComplianceAlertSent,
 * which needs a genuine Prisma.TransactionClient.
 *
 * G2/L3-F2: the file used to carry a THIRD test titled "FALSIFICATION" that
 * re-asserted C-7 exactly-once on version A a second time and could not go
 * red under the C-87 defect (a docId-keyed marker) — DELETED. The real
 * receipt is a LIVE edit of alert-marker.ts (make the writer look up the
 * FIRST version of the doc by createdAt and write under THAT id), run once
 * against this exact file, and restored — recorded verbatim in
 * FALSIFICATION-RECEIPTS-tree2.md's G2 section, not reproduced as a
 * permanently-green test here (a test that asserts against code that no
 * longer exists proves nothing about the code that does). Test 1 below now
 * also drives the SELECTOR half: after the renewal, `listExpiringDocuments`
 * at scope="due" surfaces B (not A), and `alreadySentKeys` does not contain
 * B's key before the mark — the re-arm proof end to end, not just at the
 * marker key.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rearm-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;

const session = {
  orgId: ORG_ID,
  role: "admin",
  email: "admin@example.com",
  userId: `user-${RUN}`,
};
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("server-only", () => ({}));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/compliance/documents/route";
import { POST as postVersion } from "@/app/api/compliance/documents/[id]/versions/route";
import { markComplianceAlertSent, alreadySentKeys } from "@/lib/compliance/alert-marker";
import { listExpiringDocuments } from "@/lib/compliance-expiring";

function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function postRequest(body: unknown) {
  return new NextRequest("http://local/api/compliance/documents", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function versionRequest(id: string, body: unknown) {
  return new NextRequest(`http://local/api/compliance/documents/${id}/versions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function daysFromNow(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!URL)("compliance alert re-arm (C-87, §8.7 — the panel's FND-2 target)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [ORG_ID, `Rearm ${RUN}`]
    );
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","createdAt","updatedAt") VALUES ($1,$2,$3,now(),now())`,
      [DRIVER_ID, ORG_ID, `Driver ${RUN}`]
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool?.end();
  });

  async function markerCount(docVersionId: string, leadDays: number): Promise<number> {
    const rows = await pool.query<{ n: string }>(
      `SELECT count(*)::int AS n FROM "ComplianceAlertSent" WHERE "docVersionId" = $1 AND "leadDays" = $2`,
      [docVersionId, leadDays]
    );
    return Number(rows.rows[0].n);
  }

  it("the whole re-arm story: exactly-once on A, re-arms on B after renewal, A's marker untouched", async () => {
    // 1. Version A, expiring in 44 days — at lead 45 it is due.
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId: DRIVER_ID, category: "MedicalCard", expiresOn: daysFromNow(44) })
    );
    expect(createRes.status).toBe(200);
    const { doc, version: versionA } = await createRes.json();

    // 2. First mark: claims it.
    const first = await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, versionA.id, 45));
    expect(first).toBe(true);

    // 3. C-7 exactly-once: a second call for the SAME (version, leadDays) loses.
    const second = await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, versionA.id, 45));
    expect(second).toBe(false);
    expect(await markerCount(versionA.id, 45)).toBe(1);

    // 4. Renew through the REAL route: version B, expiring in 400 days.
    const renewRes = await postVersion(versionRequest(doc.id, { expiresOn: daysFromNow(400) }), ctx(doc.id));
    expect(renewRes.status).toBe(200);
    const { version: versionB } = await renewRes.json();

    const rows = await pool.query<{ id: string; supersededAt: string | null }>(
      `SELECT id, "supersededAt" FROM "ComplianceDocVersion" WHERE "docId" = $1 ORDER BY "createdAt" ASC`,
      [doc.id]
    );
    const aRow = rows.rows.find((r) => r.id === versionA.id)!;
    const bRow = rows.rows.find((r) => r.id === versionB.id)!;
    expect(aRow.supersededAt, "A must be superseded").not.toBeNull();
    expect(bRow.supersededAt, "B must be the current version").toBeNull();

    // 4b. G2/L3-F2 SELECTOR HALF: at a simulated "now" 44 days before B's own
    //     expiry (the same due-window step 1 used for A), the scan surfaces
    //     B — never A, which is superseded and excluded by doc-current's own
    //     rule — and B's key is NOT yet in alreadySentKeys. This is the
    //     property test 1's marker-only assertions cannot see on their own:
    //     "the renewal actually reaches the due list," not just "a fresh key
    //     exists to write."
    const simulatedNow = new Date(versionB.expiresOn);
    simulatedNow.setUTCDate(simulatedNow.getUTCDate() - 44);
    const dueScan = await listExpiringDocuments(ORG_ID, {
      days: 90,
      includeInactive: false,
      scope: "due",
      now: simulatedNow,
    });
    expect(dueScan.rows.some((r) => r.versionId === versionB.id)).toBe(true);
    expect(dueScan.rows.some((r) => r.versionId === versionA.id)).toBe(false);
    const preMarkKeys = await prisma.$transaction((tx) => alreadySentKeys(tx, ORG_ID, [versionB.id]));
    expect(preMarkKeys.has(`${versionB.id}:45`)).toBe(false);

    // 5. THE RE-ARM: marking B at the same lead threshold succeeds — the
    //    whole point of keying on docVersionId rather than docId/the slot.
    const rearmed = await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, versionB.id, 45));
    expect(rearmed).toBe(true);

    // 6. A's marker was NEVER consulted or touched by the re-arm.
    expect(await markerCount(versionA.id, 45)).toBe(1);
    expect(await markerCount(versionB.id, 45)).toBe(1);
  });

  it("B1 (D-2026-0829-2, C-7 recurrence of D-2026-0804-1): marking a duplicate key inside an open transaction does NOT abort it — a later statement in the SAME transaction still succeeds", async () => {
    const createResA = await POST(
      postRequest({ subjectType: "Driver", driverId: DRIVER_ID, category: "Immigration", expiresOn: daysFromNow(44) })
    );
    expect(createResA.status).toBe(200);
    const { version: versionA } = await createResA.json();
    const createResB = await POST(
      postRequest({ subjectType: "Driver", driverId: DRIVER_ID, category: "NRCME", expiresOn: daysFromNow(44) })
    );
    expect(createResB.status).toBe(200);
    const { version: versionB } = await createResB.json();

    // Pre-fix (plain create + catch-23505), the second call's caught error
    // still leaves the transaction ABORTED: the third call would fail with
    // 25P02 "current transaction is aborted, commands ignored until end of
    // transaction block" instead of returning true.
    await prisma.$transaction(async (tx) => {
      expect(await markComplianceAlertSent(tx, ORG_ID, versionA.id, 45)).toBe(true);
      expect(await markComplianceAlertSent(tx, ORG_ID, versionA.id, 45)).toBe(false); // duplicate key, same tx
      expect(await markComplianceAlertSent(tx, ORG_ID, versionB.id, 45)).toBe(true); // a DIFFERENT key, same tx
    });

    expect(await markerCount(versionA.id, 45)).toBe(1);
    expect(await markerCount(versionB.id, 45)).toBe(1);
  });

  it("F-3 rule-edit semantics: RAISING the lead re-fires once for the SAME version; LOWERING is simply a different key", async () => {
    const createRes = await POST(
      postRequest({ subjectType: "Driver", driverId: DRIVER_ID, category: "CDL", expiresOn: daysFromNow(50) })
    );
    const { version } = await createRes.json();

    expect(await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, version.id, 45))).toBe(true);
    // RAISING to 60 re-fires once — different threshold, different key, by design.
    expect(await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, version.id, 60))).toBe(true);
    // LOWERING to 30 is likewise just a different key — the scan will simply
    // not select this version at a 30-day lead until it is actually due there.
    expect(await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, version.id, 30))).toBe(true);
    // Re-firing the SAME threshold again still loses (C-7 holds at every threshold).
    expect(await prisma.$transaction((tx) => markComplianceAlertSent(tx, ORG_ID, version.id, 45))).toBe(false);

    expect(await markerCount(version.id, 45)).toBe(1);
    expect(await markerCount(version.id, 60)).toBe(1);
    expect(await markerCount(version.id, 30)).toBe(1);
  });

});
