import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { randomUUID } from "node:crypto";

vi.mock("server-only", () => ({}));
// §8.12 step 3: EXPIRING_ROW_CAP monkey-patched to 2 so "truncated" is
// provable without seeding 1,000+ rows. Every scenario in this file is
// designed to work at this cap — each test seeds its OWN org/subjects so a
// small cap never interferes with an unrelated test.
vi.mock("@/lib/compliance-shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/compliance-shared")>();
  return { ...actual, EXPIRING_ROW_CAP: 2 };
});

import { listExpiringDocuments } from "@/lib/compliance-expiring";
import { COMPLIANCE_SETTING_KEYS, encodeComplianceSettingOverrides } from "@/lib/compliance/settings-contract";

const URL = process.env.DATABASE_URL;
const RUN = `cexp-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;

function daysFromNowIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

describe.skipIf(!URL)("compliance-expiring.ts — scope=window|due, capping, unit naming (§8.12)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  let orgCounter = 0;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await pool?.end();
  });

  async function seedOrg(): Promise<string> {
    orgCounter += 1;
    const orgId = `org-${RUN}-${orgCounter}`;
    await pool.query(
      `INSERT INTO "Organization" ("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
      [orgId, `CEXP ${RUN}-${orgCounter}`]
    );
    return orgId;
  }

  async function seedTruck(orgId: string, unitNumber: string): Promise<string> {
    const id = `trk-${RUN}-${randomUUID().slice(0, 6)}`;
    await pool.query(
      `INSERT INTO "Truck" ("id","orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [id, orgId, unitNumber]
    );
    return id;
  }

  async function seedDriver(orgId: string, name: string): Promise<string> {
    const id = `drv-${RUN}-${randomUUID().slice(0, 6)}`;
    await pool.query(
      `INSERT INTO "Driver" ("id","orgId","name","status","createdAt","updatedAt") VALUES ($1,$2,$3,'Active',now(),now())`,
      [id, orgId, name]
    );
    return id;
  }

  /** Seeds one active ComplianceDoc slot + one current expiring version, raw
   *  SQL (this file exercises the READER, not the writer — write.ts owns
   *  create semantics and is exercised elsewhere). */
  async function seedVersion(opts: {
    orgId: string;
    subjectType: "Truck" | "Driver" | "Org";
    driverId?: string;
    truckId?: string;
    docClass: string;
    category: string;
    daysUntilExpiry: number;
  }): Promise<{ docId: string; versionId: string }> {
    const docId = `doc-${RUN}-${randomUUID().slice(0, 8)}`;
    const versionId = `ver-${RUN}-${randomUUID().slice(0, 8)}`;
    await pool.query(
      `INSERT INTO "ComplianceDoc" ("id","orgId","subjectType","driverId","truckId","docClass","category","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
      [docId, opts.orgId, opts.subjectType, opts.driverId ?? null, opts.truckId ?? null, opts.docClass, opts.category]
    );
    await pool.query(
      `INSERT INTO "ComplianceDocVersion" ("id","orgId","docId","docClass","expiresOn")
       VALUES ($1,$2,$3,$4,$5)`,
      [versionId, opts.orgId, docId, opts.docClass, daysFromNowIso(opts.daysUntilExpiry)]
    );
    return { docId, versionId };
  }

  async function setLeadDaysOverride(orgId: string, overrides: Record<string, number>): Promise<void> {
    await pool.query(
      `INSERT INTO "OrgConfig" ("id","orgId","key","value","isSecret","updatedAt")
       VALUES ($1,$2,$3,$4,false,now())`,
      [`cfg-${RUN}-${randomUUID().slice(0, 8)}`, orgId, COMPLIANCE_SETTING_KEYS.leadDaysByCategory, encodeComplianceSettingOverrides(overrides)]
    );
  }

  it("C-63: a Truck slot's expiring row renders 'Truck 101', never a cuid — for every row, not just the Truck one", async () => {
    const orgId = await seedOrg();
    const truckId = await seedTruck(orgId, "101");
    await seedVersion({ orgId, subjectType: "Truck", truckId, docClass: "Document", category: "Registration", daysUntilExpiry: 10 });
    const driverId = await seedDriver(orgId, "Alice Driver");
    await seedVersion({ orgId, subjectType: "Driver", driverId, docClass: "Document", category: "CDL", daysUntilExpiry: 10 });

    const result = await listExpiringDocuments(orgId, { days: 90, includeInactive: false });
    expect(result.rows.length).toBeGreaterThan(0);
    for (const row of result.rows) {
      expect(row.subjectName, JSON.stringify(row)).not.toMatch(/^c[a-z0-9]{20,}$/);
    }
    const truckRow = result.rows.find((r) => r.subjectType === "Truck");
    expect(truckRow?.subjectName).toBe("Truck 101");
  });

  it("scope=due is server-resolved (C-2): a lowered Org lead excludes a not-yet-due UCR, while a Driver CDL at its 60-day default IS due", async () => {
    const orgId = await seedOrg();
    await setLeadDaysOverride(orgId, { "Org:UCR": 10 });
    // UCR expiring in 20 days: NOT due at lead 10.
    await seedVersion({ orgId, subjectType: "Org", docClass: "Document", category: "UCR", daysUntilExpiry: 20 });
    // CDL expiring in 50 days: due at the 60-day catalog default.
    const driverId = await seedDriver(orgId, "Bob Driver");
    await seedVersion({ orgId, subjectType: "Driver", driverId, docClass: "Document", category: "CDL", daysUntilExpiry: 50 });

    const result = await listExpiringDocuments(orgId, { days: 30, includeInactive: false, scope: "due" });
    const categories = result.rows.map((r) => r.category);
    expect(categories).not.toContain("UCR");
    expect(categories).toContain("CDL");
  });

  it("A4: the SQL boundary matches daysUntilDue EXACTLY — expiresOn=today+L is due, today+L+1 is not — for two categories with DIFFERENT resolved lead days in the SAME org, one LOWERED and one RAISED by an org override", async () => {
    const orgId = await seedOrg();
    // Driver:CDL default 60 -> lowered to 40. Driver:Insurance default 30 ->
    // raised to 50. Two different resolved groups in the same org, moved in
    // opposite directions, so this cannot pass by accident of the catalog
    // default alone.
    await setLeadDaysOverride(orgId, { "Driver:CDL": 40, "Driver:Insurance": 50 });

    const cdlAtEdgeDriver = await seedDriver(orgId, "CDL At Edge");
    const cdlPastEdgeDriver = await seedDriver(orgId, "CDL Past Edge");
    const insAtEdgeDriver = await seedDriver(orgId, "Insurance At Edge");
    const insPastEdgeDriver = await seedDriver(orgId, "Insurance Past Edge");

    const cdlAtEdge = await seedVersion({ orgId, subjectType: "Driver", driverId: cdlAtEdgeDriver, docClass: "Document", category: "CDL", daysUntilExpiry: 40 });
    const cdlPastEdge = await seedVersion({ orgId, subjectType: "Driver", driverId: cdlPastEdgeDriver, docClass: "Document", category: "CDL", daysUntilExpiry: 41 });
    const insAtEdge = await seedVersion({ orgId, subjectType: "Driver", driverId: insAtEdgeDriver, docClass: "Document", category: "Insurance", daysUntilExpiry: 50 });
    const insPastEdge = await seedVersion({ orgId, subjectType: "Driver", driverId: insPastEdgeDriver, docClass: "Document", category: "Insurance", daysUntilExpiry: 51 });

    const result = await listExpiringDocuments(orgId, { days: 90, includeInactive: false, scope: "due" });
    const versionIds = result.rows.map((r) => r.versionId);
    expect(versionIds).toContain(cdlAtEdge.versionId);
    expect(versionIds).toContain(insAtEdge.versionId);
    expect(versionIds).not.toContain(cdlPastEdge.versionId);
    expect(versionIds).not.toContain(insPastEdge.versionId);
  });

  it("A4/G5/H3/L3-F5/L5-F4: SQL PUSHDOWN PROOF — a not-due row sorted BETWEEN two due rows never even reaches the CAP+1 fetch, so it can no longer occupy a fetch slot: 2 due + 1 interleaved not-due returns exactly the 2 due rows and truncated:false", async () => {
    const orgId = await seedOrg();
    const d1 = await seedDriver(orgId, "Driver One");
    const d2 = await seedDriver(orgId, "Driver Two");
    const d3 = await seedDriver(orgId, "Driver Three");
    // Soonest-first: due(3d) < NOT-due(5d, Filing/Other has leadDays=0, so
    // 5 days out is nowhere near due) < due(7d). Pre-A4, all three fell
    // inside the CAP+1(=3)-row SQL fetch window and the not-due row occupied
    // a fetch slot (proven by the old version of this test: truncated:true
    // even though only 2 rows were actually due). Post-A4, the not-due row
    // fails its OWN group's SQL boundary (leadDays=0 => expiresOn < tomorrow)
    // and never reaches the fetch at all — the fetch sees only the 2 due
    // rows, well under CAP+1(=3), so truncated is now honestly false.
    await seedVersion({ orgId, subjectType: "Driver", driverId: d1, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 3 }); // due (lead 45)
    await seedVersion({ orgId, subjectType: "Driver", driverId: d2, docClass: "Filing", category: "Other", daysUntilExpiry: 5 }); // lead 0, NOT due
    await seedVersion({ orgId, subjectType: "Driver", driverId: d3, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 7 }); // due (lead 45)

    const result = await listExpiringDocuments(orgId, { days: 90, includeInactive: false, scope: "due" });
    expect(result.rows.every((r) => r.due)).toBe(true);
    expect(result.rows.map((r) => r.daysLeft).sort((a, b) => a - b)).toEqual([3, 7]);
    // A4: the fetch itself saw only 2 rows (2 < CAP+1=3) — SQL is the
    // authority for scope="due" now, so truncated correctly reports "no
    // wider read exists beyond this response" instead of the old
    // conservative-over-report ("the window's raw fetch hit its ceiling").
    expect(result.truncated).toBe(false);
  });

  it("A4: the SQL fetch alone returns only due rows — every returned row has due:true even for a not-due row that sorts BEFORE every due row, with 4 due rows exactly filling the CAP soonest-first", async () => {
    const orgId = await seedOrg();
    const notDueBefore = await seedDriver(orgId, "Not Due Before");
    const dueA = await seedDriver(orgId, "Due A");
    const notDueBetween1 = await seedDriver(orgId, "Not Due Between 1");
    const dueB = await seedDriver(orgId, "Due B");
    const notDueBetween2 = await seedDriver(orgId, "Not Due Between 2");
    const dueC = await seedDriver(orgId, "Due C");
    const notDueBetween3 = await seedDriver(orgId, "Not Due Between 3");
    const dueD = await seedDriver(orgId, "Due D");
    // Soonest-first: NOT-due(1d) < due(2d) < NOT-due(3d) < due(4d) <
    // NOT-due(5d) < due(6d) < NOT-due(7d) < due(8d). The FIRST row in sort
    // order is NOT due — proving item A4 step 3's "even when it sorts
    // BEFORE the due rows" — and every not-due row (Filing/Other, lead 0)
    // fails its own group's SQL boundary, so none of the 4 decoys ever
    // reaches the fetch. Only the 4 due rows (MedicalCard, lead 45) compete
    // for the CAP+1(=3) fetch slots; take: CAP+1 returns the 3 soonest due
    // rows [2,4,6], and the CAP(=2) response slice keeps the 2 soonest.
    await seedVersion({ orgId, subjectType: "Driver", driverId: notDueBefore, docClass: "Filing", category: "Other", daysUntilExpiry: 1 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: dueA, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 2 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: notDueBetween1, docClass: "Filing", category: "Other", daysUntilExpiry: 3 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: dueB, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 4 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: notDueBetween2, docClass: "Filing", category: "Other", daysUntilExpiry: 5 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: dueC, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 6 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: notDueBetween3, docClass: "Filing", category: "Other", daysUntilExpiry: 7 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: dueD, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 8 });

    const result = await listExpiringDocuments(orgId, { days: 90, includeInactive: false, scope: "due" });
    expect(result.rows.length).toBe(2);
    expect(result.rows.every((r) => r.due)).toBe(true);
    expect(result.rows.map((r) => r.daysLeft)).toEqual([2, 4]);
    expect(result.truncated).toBe(true);
  });

  it("the CAP+1 sizing makes 'truncated' honest: 3 due rows against a CAP of 2 returns exactly 2, soonest-first, and reports truncated:true", async () => {
    const orgId = await seedOrg();
    const d1 = await seedDriver(orgId, "Driver Four");
    const d2 = await seedDriver(orgId, "Driver Five");
    const d3 = await seedDriver(orgId, "Driver Six");
    await seedVersion({ orgId, subjectType: "Driver", driverId: d1, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 5 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: d2, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 6 });
    await seedVersion({ orgId, subjectType: "Driver", driverId: d3, docClass: "Document", category: "MedicalCard", daysUntilExpiry: 7 });

    const result = await listExpiringDocuments(orgId, { days: 90, includeInactive: false, scope: "due" });
    expect(result.rows.length).toBe(2);
    expect(result.rows.every((r) => r.due)).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.rows.map((r) => r.daysLeft)).toEqual([5, 6]);
  });

  it("Org rows are always included even with includeInactive:false (only a Driver has an active/inactive concept)", async () => {
    const orgId = await seedOrg();
    await seedVersion({ orgId, subjectType: "Org", docClass: "Document", category: "UCR", daysUntilExpiry: 10 });

    const result = await listExpiringDocuments(orgId, { days: 30, includeInactive: false });
    expect(result.rows.some((r) => r.subjectType === "Org")).toBe(true);
  });

  it("D1/L4-F4/L2-F3: an ARCHIVED truck's expiring registration stops counting once includeInactive is false, same as an Inactive driver's — and includeInactive:true lifts the filter", async () => {
    const orgId = await seedOrg();
    const truckId = await seedTruck(orgId, "9101");
    await seedVersion({ orgId, subjectType: "Truck", truckId, docClass: "Document", category: "Registration", daysUntilExpiry: 10 });
    await pool.query(`UPDATE "Truck" SET "archivedAt" = now() WHERE id = $1`, [truckId]);

    const active = await listExpiringDocuments(orgId, { days: 30, includeInactive: false });
    expect(active.rows.some((r) => r.subjectType === "Truck")).toBe(false);

    const withInactive = await listExpiringDocuments(orgId, { days: 30, includeInactive: true });
    expect(withInactive.rows.some((r) => r.subjectType === "Truck")).toBe(true);
  });
});
