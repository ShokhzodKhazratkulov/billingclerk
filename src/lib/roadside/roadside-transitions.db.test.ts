import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { VALID_VIOLATION, countRows, ctx, vctx, inspectionRow, jsonRequest, seedDriver, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-2 / C-30 (ARCH-SPEC-tree2 §8.5) through the REAL routes on one seeded
 * inspection: certify preconditions, the stamp (certifiedByEmail SNAPSHOTTED
 * from the session), the violation freeze, the HEADER freeze (refute F1 —
 * the identity the stamp certified cannot be restated), close/reopen with
 * the stamp cleared, close-needs-certification, status-is-never-a-PATCH-
 * field, and the DB half: a raw reopen that leaves the stamp in place is
 * refused by RoadsideInspection_certification_stamp_check.
 *
 * Falsified by (a) dropping `certifiedByEmail: null` from the reopen branch
 * → the admin reopen 409s stamp-invariant (the DB refuses) → red; (b)
 * replacing nextStatus() with a literal chain that also allows
 * Closed→CorrectionCertified → "certify from Closed → 409" red; (c) F1:
 * deleting the violationsMutable check from updateInspectionHeader → case
 * (10) returns 200 and driverId changes → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rtr-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const DRIVER2_ID = `drv2-${RUN}`;
const { sessionRef, putDocument, deleteDocument } = vi.hoisted(() => ({
  sessionRef: { current: { orgId: "", role: "dispatcher", email: "safety@example.com", userId: "u1" } },
  putDocument: vi.fn(async (_buffer: Buffer, options: { key?: string }) => options.key ?? "missing-key"),
  deleteDocument: vi.fn(async () => undefined),
}));
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => sessionRef.current) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
// R2 is mocked (no bucket locally); isOrgNamespacedKey stays real. The
// writer, withOrg and prisma are REAL — this is the panel L1-F1 db case.
vi.mock("@/lib/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/storage")>();
  return { ...actual, isStorageConfigured: () => true, putDocument, deleteDocument };
});

import { NextRequest } from "next/server";
import { POST as postInspection } from "@/app/api/safety/roadside/route";
import { PATCH as patchInspection } from "@/app/api/safety/roadside/[id]/route";
import { POST as postViolation } from "@/app/api/safety/roadside/[id]/violations/route";
import { DELETE as deleteViolation, PATCH as patchViolation } from "@/app/api/safety/roadside/[id]/violations/[violationId]/route";
import { POST as postCertify } from "@/app/api/safety/roadside/[id]/certify/route";
import { POST as postStatus } from "@/app/api/safety/roadside/[id]/status/route";
import { POST as postReport } from "@/app/api/safety/roadside/[id]/report/route";

function uploadRequest(id: string) {
  const form = new FormData();
  form.set("file", new File(["pdf-bytes"], "replacement.pdf", { type: "application/pdf" }));
  return new NextRequest(`http://local/api/safety/roadside/${id}/report`, { method: "POST", body: form });
}

const asRole = (role: string) => { sessionRef.current = { orgId: ORG_ID, role, email: `${role}@example.com`, userId: `u-${role}` }; };

describe.skipIf(!URL)("roadside transitions + the certification stamp (C-2/C-30, §8.5)", () => {
  let pool: pg.Pool;
  let id = "";
  let violationId = "";

  const certify = (note?: string) => postCertify(jsonRequest(`/api/safety/roadside/${id}/certify`, "POST", note ? { certificationNote: note } : {}), ctx(id));
  const status = (action: string) => postStatus(jsonRequest(`/api/safety/roadside/${id}/status`, "POST", { action }), ctx(id));
  const patchHeader = (body: unknown) => patchInspection(jsonRequest(`/api/safety/roadside/${id}`, "PATCH", body), ctx(id));

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG_ID, `RTR ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER2_ID, `Driver two ${RUN}`);
    asRole("dispatcher");
    const res = await postInspection(jsonRequest("/api/safety/roadside", "POST", { reportNumber: `T-${RUN}`, inspectionDate: "2026-08-30", level: 1, driverId: DRIVER_ID }));
    expect(res.status).toBe(201);
    id = (await res.json()).inspection.id;
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it("(2) certify with ZERO violations → 422 nothing-to-certify", async () => {
    asRole("dispatcher");
    const res = await certify();
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("nothing-to-certify");
  });

  it("(1) certify with one UNCORRECTED violation → 422 uncorrected-violations; status Open; stamp columns NULL", async () => {
    const add = await postViolation(jsonRequest(`/api/safety/roadside/${id}/violations`, "POST", VALID_VIOLATION), ctx(id));
    expect(add.status).toBe(201);
    violationId = (await add.json()).violation.id;
    const res = await certify();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "uncorrected-violations", count: 1 });
    expect(await inspectionRow(pool, id)).toMatchObject({ status: "Open", correctedAt: null, certifiedByEmail: null, certificationNote: null });
  });

  it("a partial header PATCH cannot make the existing driver its own co-driver", async () => {
    const before = await inspectionRow(pool, id);
    const res = await patchHeader({ coDriverId: DRIVER_ID });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("co-driver-equals-driver");
    const after = await inspectionRow(pool, id);
    expect(after!.coDriverId).toBeNull();
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it("(3) after the correction, a dispatcher certifies with a note → CorrectionCertified, correctedAt set, certifiedByEmail = the SESSION email, note stored", async () => {
    const fix = await patchViolation(jsonRequest(`/api/safety/roadside/${id}/violations/${violationId}`, "PATCH", { correctedAt: "2026-09-01", correctionNote: "Steer tires replaced" }), vctx(id, violationId));
    expect(fix.status).toBe(200);
    const res = await certify("All items corrected 9/1");
    expect(res.status).toBe(200);
    const row = await inspectionRow(pool, id);
    expect(row).toMatchObject({ status: "CorrectionCertified", certifiedByEmail: "dispatcher@example.com", certificationNote: "All items corrected 9/1" });
    expect(row!.correctedAt).not.toBeNull();
  });

  it("(4) POST a violation on the certified row → 409 violations-frozen; count unchanged", async () => {
    const res = await postViolation(jsonRequest(`/api/safety/roadside/${id}/violations`, "POST", VALID_VIOLATION), ctx(id));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("violations-frozen");
    expect(await countRows(pool, "RoadsideViolation", ORG_ID)).toBe(1);
  });

  it("(4b) panel L1-F1: a report-scan upload on the certified row → 409 header-frozen; the minted object is compensated, no previous object is deleted, the pointer is unchanged", async () => {
    putDocument.mockClear();
    deleteDocument.mockClear();
    const before = await inspectionRow(pool, id);
    const res = await postReport(uploadRequest(id), ctx(id));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("header-frozen");
    expect(putDocument).toHaveBeenCalledTimes(1);
    expect(deleteDocument).toHaveBeenCalledTimes(1);
    const mintedKey = putDocument.mock.calls[0]?.[1].key;
    expect(mintedKey).toMatch(new RegExp(`^documents/roadside-reports/${ORG_ID}/`));
    expect(deleteDocument).toHaveBeenCalledWith(mintedKey);
    const after = await inspectionRow(pool, id);
    expect(after!.reportFileKey).toBe(before!.reportFileKey);
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it("(10) F1: the HEADER is frozen on the certified row — driver / reportNumber / level / inspectionDate each 409 header-frozen, row + updatedAt unchanged", async () => {
    const before = await inspectionRow(pool, id);
    for (const body of [{ driverId: DRIVER2_ID }, { reportNumber: "X" }, { level: 3 }, { inspectionDate: "2026-01-01" }]) {
      const res = await patchHeader(body);
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect((await res.json()).error).toBe("header-frozen");
    }
    const after = await inspectionRow(pool, id);
    expect(after).toMatchObject({ driverId: DRIVER_ID, reportNumber: `T-${RUN}`, level: 1 });
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
  });

  it("certify from CorrectionCertified → 409 illegal-transition (nextStatus is the only legality check)", async () => {
    const res = await certify();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "illegal-transition", from: "CorrectionCertified", action: "certify" });
  });

  it("(5) close → Closed with the stamp PRESERVED", async () => {
    expect((await status("close")).status).toBe(200);
    const row = await inspectionRow(pool, id);
    expect(row).toMatchObject({ status: "Closed", certifiedByEmail: "dispatcher@example.com" });
    expect(row!.correctedAt).not.toBeNull();
  });

  it("(10b) the header stays frozen on the Closed row (F1) — all four fields 409", async () => {
    for (const body of [{ driverId: DRIVER2_ID }, { reportNumber: "X" }, { level: 3 }, { inspectionDate: "2026-01-01" }]) {
      expect((await patchHeader(body)).status, JSON.stringify(body)).toBe(409);
    }
    expect((await inspectionRow(pool, id))!.driverId).toBe(DRIVER_ID);
  });

  it("certify from Closed → 409 illegal-transition (the falsification (b) case: a literal chain that allowed Closed→CorrectionCertified would 200 here)", async () => {
    const res = await certify();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "illegal-transition", from: "Closed", action: "certify" });
    expect((await inspectionRow(pool, id))!.status).toBe("Closed");
  });

  it("(6) reopen as dispatcher → 403; as admin → Open with ALL THREE stamp columns NULL", async () => {
    asRole("dispatcher");
    const refused = await status("reopen");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "Forbidden", need: ["admin"], have: "dispatcher" });
    expect((await inspectionRow(pool, id))!.status).toBe("Closed");
    asRole("admin");
    expect((await status("reopen")).status).toBe(200);
    expect(await inspectionRow(pool, id)).toMatchObject({ status: "Open", correctedAt: null, certifiedByEmail: null, certificationNote: null });
  });

  it("(10c) after the reopen, the same header PATCH → 200 and driverId changes", async () => {
    asRole("dispatcher");
    const res = await patchHeader({ driverId: DRIVER2_ID });
    expect(res.status).toBe(200);
    expect((await inspectionRow(pool, id))!.driverId).toBe(DRIVER2_ID);
  });

  it("(7) close from Open with a violation present → 422 close-needs-certification; remove it; close → Closed clean", async () => {
    const refused = await status("close");
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toBe("close-needs-certification");
    expect((await deleteViolation(jsonRequest(`/api/safety/roadside/${id}/violations/${violationId}`, "DELETE"), vctx(id, violationId))).status).toBe(200);
    expect((await status("close")).status).toBe(200);
    expect(await inspectionRow(pool, id)).toMatchObject({ status: "Closed", certifiedByEmail: null, correctedAt: null });
  });

  it("(8) PATCH [id] { status: 'Closed' } is a 400 — status is never a PATCH field", async () => {
    asRole("admin");
    expect((await status("reopen")).status).toBe(200);
    expect((await patchHeader({ status: "Closed" })).status).toBe(400);
    expect((await inspectionRow(pool, id))!.status).toBe("Open");
  });

  it("(9) DB half of C-30: a raw UPDATE back to Open that leaves the stamp in place is refused by RoadsideInspection_certification_stamp_check", async () => {
    // Build a second certified row through the routes, then reopen it RAW.
    asRole("dispatcher");
    const created = await postInspection(jsonRequest("/api/safety/roadside", "POST", { reportNumber: `T2-${RUN}`, inspectionDate: "2026-08-30", level: 1, driverId: DRIVER_ID }));
    const id2 = (await created.json()).inspection.id as string;
    const add = await postViolation(jsonRequest(`/api/safety/roadside/${id2}/violations`, "POST", { ...VALID_VIOLATION, correctedAt: "2026-09-01" }), ctx(id2));
    expect(add.status).toBe(201);
    expect((await postCertify(jsonRequest(`/api/safety/roadside/${id2}/certify`, "POST", {}), ctx(id2))).status).toBe(200);
    await expect(pool.query(`UPDATE "RoadsideInspection" SET status = 'Open' WHERE id = $1`, [id2])).rejects.toMatchObject({
      code: "23514",
      message: expect.stringMatching(/RoadsideInspection_certification_stamp_check/),
    });
    // And the inverse: CorrectionCertified without a stamp is refused too.
    await expect(pool.query(`UPDATE "RoadsideInspection" SET "certifiedByEmail" = NULL WHERE id = $1`, [id2])).rejects.toMatchObject({ code: "23514" });
  });
});
