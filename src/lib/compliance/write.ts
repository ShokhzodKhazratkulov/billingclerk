import "server-only";
/**
 * THE single writer for ComplianceDoc/ComplianceDocVersion (§4.4 rule 4,
 * enforced by the NO_DIRECT_COMPLIANCE_WRITE lint selector in
 * eslint.config.mjs and by compliance-single-writer.test.ts). Entry points:
 *
 *   upsertSlotAndVersion — create (or find) the subject×category slot and add
 *   a new CURRENT version, superseding whatever was current before, inside
 *   the caller's own `withOrg(orgId, tx => ...)` transaction (this function
 *   never opens its own transaction — same composition as
 *   syncDriverLicenseExpiration did, src/lib/driver-license-sync.ts:27-31,
 *   now retired).
 *
 *   addVersionToSlot — the KNOWN-SLOT twin (L5-F7/G5): the caller already
 *   knows the docId (POST [id]/versions) and must land on THAT slot, never a
 *   freshly-minted one if an admin's archive races the read. Locks the slot
 *   by id under the same FOR UPDATE the fresh-write path uses.
 *
 *   archiveSlot / restoreSlot — the closest thing to a delete/undelete this
 *   design has: archiveSlot frees the category slot; restoreSlot (L5-F1/G1)
 *   is its inverse. Neither touches versions; the history is the retention
 *   artefact (F-1).
 *
 * LOCK ORDER (C-57, docs/DEFECT_LOG.md:3709): slot -> outgoing version ->
 * incoming version, ALWAYS, with no branch that can reorder it. Two
 * concurrent uploads on the same tenant meet at the slot's `FOR UPDATE` and
 * serialise there; neither can be holding a version row lock while waiting for
 * the slot, because the supersede step cannot run before the slot lock
 * returns. `withOrg` is a real interactive transaction holding every lock to
 * COMMIT (src/lib/with-org.ts:62-68), which is why the order must be
 * structural rather than conventional — compliance-lock-order.test.ts asserts
 * the INDEX ORDER of the three markers below, comment-stripped, inside
 * upsertSlotAndVersion's own body.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { ComplianceDoc, ComplianceDocVersion } from "@prisma/client";
import {
  complianceSpec,
  consentCategoryFor,
  isInternalCategory,
  type ComplianceDocClass,
} from "./catalog";
import { currentVersionByCategory } from "./doc-current";
import { subjectData, type ComplianceSubject } from "./subject";
import { parseDateDay } from "@/lib/date-utils";
import { isUniqueViolation } from "@/lib/prisma-errors";

export interface ComplianceWriteFields {
  issuedOn?: string | null;
  expiresOn?: string | null;
  signedOn?: string | null;
  documentNumber?: string | null;
  issuingAuthority?: string | null;
  cdlClass?: string | null;
  cdlEndorsements?: string[];
  notes?: string | null;
  filename?: string | null;
}

export interface ComplianceWriteInput {
  subject: ComplianceSubject;
  category: string;
  fields: ComplianceWriteFields;
  /** SERVER-MINTED by the route; never accepted from the client body. Null for
   *  a metadata-only version. */
  fileKey: string | null;
  /** SNAPSHOTTED from the session (org.email) at write time — the
   *  AuditLog.userEmail convention, never a *ByUserId column resolved to a
   *  name later (D-9). */
  recordedByEmail: string | null;
  /** Product-owned categories are refused unless their owning route opts in. */
  allowInternal?: boolean;
}

export type ComplianceWriteRefusalCode =
  | "unknown-category"
  | "expiry-required"
  | "signature-required"
  | "subject-not-found"
  | "missing-consent"
  | "slot-conflict"
  | "slot-archived"
  | "category-active"
  | "category-internal"
  | "not-found";

export interface ComplianceWriteRefusal {
  code: ComplianceWriteRefusalCode;
  status: number;
  detail?: Record<string, unknown>;
}

export type ComplianceWriteResult =
  | {
      ok: true;
      doc: ComplianceDoc;
      version: ComplianceDocVersion;
      /** The id of the version this write superseded, or null for the first
       *  version of a slot (§5.5, L2-F3) — read BEFORE the supersede write,
       *  never a literal. */
      supersededVersionId: string | null;
    }
  | { ok: false; refusal: ComplianceWriteRefusal };

export type ComplianceArchiveResult = { ok: true } | { ok: false; refusal: ComplianceWriteRefusal };

/** The subject-predicate SQL fragment matching the partial-unique index for
 *  this subject's category — pure string composition, no lock keyword here on
 *  purpose, so the FOR UPDATE call site below is the only place that word
 *  appears in this function. */
function subjectPredicateSql(subject: ComplianceSubject): Prisma.Sql {
  if (subject.type === "Driver") {
    return Prisma.sql`"subjectType" = 'Driver' AND "driverId" = ${subject.id}`;
  }
  if (subject.type === "Truck") {
    return Prisma.sql`"subjectType" = 'Truck' AND "truckId" = ${subject.id}`;
  }
  if (subject.type === "Trailer") {
    return Prisma.sql`"subjectType" = 'Trailer' AND "trailerId" = ${subject.id}`;
  }
  return Prisma.sql`"subjectType" = 'Org'`;
}

/** The ComplianceSubject for an already-loaded ComplianceDoc row — the same
 *  projection subject.ts's subjectWhere/subjectData use in the other
 *  direction, kept local because it operates on the Prisma model shape. */
function subjectFromDoc(doc: ComplianceDoc): ComplianceSubject {
  if (doc.subjectType === "Driver") return { type: "Driver", id: doc.driverId! };
  if (doc.subjectType === "Truck") return { type: "Truck", id: doc.truckId! };
  if (doc.subjectType === "Trailer") return { type: "Trailer", id: doc.trailerId! };
  return { type: "Org" };
}

/**
 * STEP 0 + STEP 1, pure (no tx): catalog membership, then the docClass<->date
 * shape rule. Exported so upload/route.ts can refuse BEFORE the R2 PUT
 * (L2-F1) without duplicating this logic and risking drift (L2-F1
 * prerequisite) — both the fresh-slot and known-slot writers below call this
 * SAME function, so the two paths cannot disagree about what counts as valid.
 * Both rules are ALSO database CHECKs (migration 20260828140000): the app
 * refusal exists to return a message; the CHECK exists so no future writer,
 * including a raw-SQL one, can skip it.
 */
export function validateComplianceShape(
  subjectType: string,
  category: string,
  fields: Pick<ComplianceWriteFields, "expiresOn" | "signedOn">,
  options: { allowInternal?: boolean } = {}
): { ok: true; docClass: ComplianceDocClass } | { ok: false; refusal: ComplianceWriteRefusal } {
  const spec = complianceSpec(subjectType, category);
  if (!spec) {
    return { ok: false, refusal: { code: "unknown-category", status: 400 } };
  }
  // Product-owned categories must be refused by the same pure gate upload
  // routes run BEFORE external storage I/O. Enforcing this only in the
  // transaction-bound writer leaves a crafted generic upload dependent on a
  // best-effort compensating delete (C-7).
  if (spec.internal === true && !options.allowInternal) {
    return {
      ok: false,
      refusal: {
        code: "category-internal",
        status: 422,
        detail: { route: "/api/safety/accidents/[id]/police-report" },
      },
    };
  }
  const docClass = spec.docClass; // never taken from the caller
  if (docClass === "Document" && !fields.expiresOn) {
    return { ok: false, refusal: { code: "expiry-required", status: 422 } };
  }
  // An Agreement is evidence of a SIGNATURE (L4-F2/B1): a version with no
  // signedOn cannot satisfy a downstream consent gate, so refuse it at the
  // source rather than let it render "Current" while every gated upload it
  // was supposed to authorize keeps refusing missing-consent. Expiry on an
  // Agreement is OPTIONAL, not forbidden (L1-F1) — a time-boxed Clearinghouse
  // consent legitimately carries one.
  if (docClass === "Agreement" && !fields.signedOn) {
    return { ok: false, refusal: { code: "signature-required", status: 422 } };
  }
  // A Filing requires NEITHER date (spec §0.3). Both are still LEGAL and both
  // still round-trip: a lease with a term records an expiresOn and then alerts
  // through the ordinary path, because dq-status.ts:98 and
  // compliance-expiring.ts branch on the VALUE, never on the class. There is no
  // refusal code for a Filing, on purpose: the class exists precisely so that
  // "no dates" is a valid document.
  if (docClass === "Filing") return { ok: true, docClass };
  return { ok: true, docClass };
}

/**
 * Called INSIDE the caller's withOrg(orgId, tx => ...) transaction. Never
 * opens its own transaction.
 */
export async function upsertSlotAndVersion(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: ComplianceWriteInput
): Promise<ComplianceWriteResult> {
  // STEP 0/1 — vocabulary + shape (B4: shared with addVersionToSlot and the
  // upload route's pre-PUT check via validateComplianceShape).
  const shape = validateComplianceShape(
    input.subject.type,
    input.category,
    input.fields,
    { allowInternal: input.allowInternal }
  );
  if (!shape.ok) return shape;
  const docClass = shape.docClass;

  // STEP 2 — subject exists and is ours. Turns a cross-org id into a clean 404
  // rather than a silent RLS insert failure. Org: no lookup, orgId IS the
  // subject. Truck/Trailer exclude an archived unit (X2): a compliance slot
  // must not be mintable on retired equipment. Driver is DELIBERATELY left
  // unfiltered by status: retention says a DQ file must stay completable for
  // an Inactive driver (drivers tombstone by status, never by delete —
  // migration.sql's F-1 rationale), so an Inactive driver can still receive a
  // document write.
  if (input.subject.type === "Driver") {
    const driver = await tx.driver.findFirst({
      where: { id: input.subject.id, orgId },
      select: { id: true },
    });
    if (!driver) return { ok: false, refusal: { code: "subject-not-found", status: 404 } };
  } else if (input.subject.type === "Truck") {
    const truck = await tx.truck.findFirst({
      where: { id: input.subject.id, orgId, archivedAt: null },
      select: { id: true },
    });
    if (!truck) return { ok: false, refusal: { code: "subject-not-found", status: 404 } };
  } else if (input.subject.type === "Trailer") {
    const trailer = await tx.trailer.findFirst({
      where: { id: input.subject.id, orgId, archivedAt: null },
      select: { id: true },
    });
    if (!trailer) return { ok: false, refusal: { code: "subject-not-found", status: 404 } };
  }

  // STEP 3 — CONSENT GATE (C-2). Runs BEFORE any row is touched, so a refusal
  // here leaves the transaction empty — no half-written DQ file.
  const consent = consentCategoryFor(input.subject.type, input.category);
  if (consent !== null) {
    const consentVersions = await currentVersionByCategory(tx, orgId, input.subject, [consent]);
    const signed = consentVersions.get(consent);
    // prisma-not-ok: signedOn is exactly the column whose NULLs must be
    // excluded here — the gate is about the SIGNATURE, not the row.
    if (!signed?.signedOn) {
      return {
        ok: false,
        refusal: { code: "missing-consent", status: 422, detail: { requires: consent } },
      };
    }
  }

  // STEP 4 — LOCK THE SLOT (lock order step 1 of 3). The INSERT races against
  // the partial unique ComplianceDoc_<subject>_category_active_key, so two
  // concurrent uploads of the same category produce ONE slot; the loser's ON
  // CONFLICT DO NOTHING is a no-op and its SELECT ... FOR UPDATE blocks on the
  // winner. `ON CONFLICT` cannot name a partial index by column list, so the
  // unqualified form is exactly the semantics wanted here.
  //
  // Ids: the slot id is minted with randomUUID() while the model declares
  // @default(cuid()) — a cosmetic divergence (both are TEXT columns; no
  // id-shape assertion exists anywhere in the tree) kept because this repo
  // has no exported cuid helper outside Prisma's own generator (G6).
  const cols = subjectData(input.subject);
  const insertId = randomUUID();
  await tx.$executeRaw`
    INSERT INTO "ComplianceDoc"
      ("id", "orgId", "subjectType", "driverId", "truckId", "trailerId", "docClass", "category", "updatedAt")
    VALUES
      (${insertId}, ${orgId}, ${cols.subjectType}, ${cols.driverId}, ${cols.truckId}, ${cols.trailerId}, ${docClass}, ${input.category}, now())
    ON CONFLICT DO NOTHING
  `;
  const predicate = subjectPredicateSql(input.subject);
  const slots = await tx.$queryRaw<ComplianceDoc[]>`
    SELECT * FROM "ComplianceDoc"
    WHERE "orgId" = ${orgId} AND "category" = ${input.category} AND ${predicate} AND "archivedAt" IS NULL
    FOR UPDATE
  `;
  const slot = slots[0];
  if (!slot) {
    return { ok: false, refusal: { code: "slot-conflict", status: 409 } };
  }

  // STEP 5 — LOCK + SUPERSEDE THE OUTGOING VERSION (lock order step 2 of 3).
  // Read the outgoing current version's id BEFORE superseding it (L2-F3): a
  // literal `supersededVersionId: null` in the audit log is a false
  // statement whenever a version WAS replaced. updateMany, not update: zero
  // rows is the legal first-version case.
  const outgoing = await tx.complianceDocVersion.findFirst({
    where: { orgId, docId: slot.id, supersededAt: null }, // LOOKUP (C-1)
    select: { id: true },
  });
  await tx.complianceDocVersion.updateMany({
    where: { orgId, docId: slot.id, supersededAt: null },
    data: { supersededAt: new Date() },
  });

  // STEP 6 — INSERT THE INCOMING VERSION (lock order step 3 of 3). docClass is
  // copied off the slot — never accepted from the caller — and the parent FK
  // (ComplianceDocVersion_orgId_docId_docClass_fkey) refuses a mismatch.
  const version = await tx.complianceDocVersion.create({
    data: {
      orgId,
      docId: slot.id,
      docClass,
      issuedOn: parseDateDay(input.fields.issuedOn ?? null),
      expiresOn: parseDateDay(input.fields.expiresOn ?? null),
      signedOn: parseDateDay(input.fields.signedOn ?? null),
      fileKey: input.fileKey,
      filename: input.fields.filename ?? null,
      documentNumber: input.fields.documentNumber ?? null,
      issuingAuthority: input.fields.issuingAuthority ?? null,
      cdlClass: input.fields.cdlClass ?? null,
      cdlEndorsements: input.fields.cdlEndorsements ?? [],
      notes: input.fields.notes ?? null,
      recordedByEmail: input.recordedByEmail,
      supersededAt: null,
    },
  });

  // STEP 7.
  return { ok: true, doc: slot, version, supersededVersionId: outgoing?.id ?? null };
}

export interface ComplianceAddVersionToSlotInput {
  docId: string;
  fields: ComplianceWriteFields;
  fileKey: string | null;
  recordedByEmail: string | null;
  allowInternal?: boolean;
}

/**
 * The KNOWN-SLOT entry point for POST /api/compliance/documents/[id]/versions
 * (L5-F7/G5). A caller who already knows the docId must land on THAT slot,
 * never re-resolve by (subject, category) the way upsertSlotAndVersion does
 * for a brand-new write: under READ COMMITTED, an admin's PATCH archive
 * committing between the caller's read and an un-locked re-resolve would no
 * longer conflict with the active partial index, silently minting a SECOND
 * slot for the category and splitting the DQ history across two docIds. This
 * function locks the slot by id FIRST (same lock order as
 * upsertSlotAndVersion: slot -> outgoing version -> incoming version) and
 * refuses with 409 slot-archived when it finds nothing under the lock,
 * instead of ever creating a new row.
 */
export async function addVersionToSlot(
  tx: Prisma.TransactionClient,
  orgId: string,
  input: ComplianceAddVersionToSlotInput
): Promise<ComplianceWriteResult> {
  const slots = await tx.$queryRaw<ComplianceDoc[]>`
    SELECT * FROM "ComplianceDoc"
    WHERE "id" = ${input.docId} AND "orgId" = ${orgId} AND "archivedAt" IS NULL
    FOR UPDATE
  `;
  const slot = slots[0];
  if (!slot) {
    return { ok: false, refusal: { code: "slot-archived", status: 409 } };
  }

  const shape = validateComplianceShape(
    slot.subjectType,
    slot.category,
    input.fields,
    { allowInternal: input.allowInternal }
  );
  if (!shape.ok) return shape;
  const docClass = shape.docClass;

  // Mirror of upsertSlotAndVersion STEP 2 (X2/R1-F3): a Truck/Trailer must not
  // still be archived when a new version lands on its slot — the fresh-write
  // path already refuses this, so the known-slot path must not be a second,
  // laxer door onto the same rule. Driver is DELIBERATELY left unfiltered by
  // status, same reasoning as STEP 2: drivers tombstone by status, never by
  // delete, so an Inactive driver can still receive a document write.
  if (slot.subjectType === "Truck") {
    const truck = await tx.truck.findFirst({
      where: { id: slot.truckId!, orgId, archivedAt: null },
      select: { id: true },
    });
    if (!truck) return { ok: false, refusal: { code: "subject-not-found", status: 404 } };
  } else if (slot.subjectType === "Trailer") {
    const trailer = await tx.trailer.findFirst({
      where: { id: slot.trailerId!, orgId, archivedAt: null },
      select: { id: true },
    });
    if (!trailer) return { ok: false, refusal: { code: "subject-not-found", status: 404 } };
  }

  const consent = consentCategoryFor(slot.subjectType, slot.category);
  if (consent !== null) {
    const consentVersions = await currentVersionByCategory(tx, orgId, subjectFromDoc(slot), [consent]);
    const signed = consentVersions.get(consent);
    // prisma-not-ok: signedOn is the column whose NULLs must be excluded here.
    if (!signed?.signedOn) {
      return {
        ok: false,
        refusal: { code: "missing-consent", status: 422, detail: { requires: consent } },
      };
    }
  }

  const outgoing = await tx.complianceDocVersion.findFirst({
    where: { orgId, docId: slot.id, supersededAt: null }, // LOOKUP (C-1)
    select: { id: true },
  });
  await tx.complianceDocVersion.updateMany({
    where: { orgId, docId: slot.id, supersededAt: null },
    data: { supersededAt: new Date() },
  });
  const version = await tx.complianceDocVersion.create({
    data: {
      orgId,
      docId: slot.id,
      docClass,
      issuedOn: parseDateDay(input.fields.issuedOn ?? null),
      expiresOn: parseDateDay(input.fields.expiresOn ?? null),
      signedOn: parseDateDay(input.fields.signedOn ?? null),
      fileKey: input.fileKey,
      filename: input.fields.filename ?? null,
      documentNumber: input.fields.documentNumber ?? null,
      issuingAuthority: input.fields.issuingAuthority ?? null,
      cdlClass: input.fields.cdlClass ?? null,
      cdlEndorsements: input.fields.cdlEndorsements ?? [],
      notes: input.fields.notes ?? null,
      recordedByEmail: input.recordedByEmail,
      supersededAt: null,
    },
  });

  return { ok: true, doc: slot, version, supersededVersionId: outgoing?.id ?? null };
}

/**
 * The closest thing to a delete this design has: frees the category slot and
 * removes the row from every compliance read. Never touches versions — the
 * history is the retention artefact. count===0 is a 404, not a silent
 * success (a slot that is already archived, or another org's, or missing).
 */
export async function archiveSlot(
  tx: Prisma.TransactionClient,
  orgId: string,
  docId: string
): Promise<ComplianceArchiveResult> {
  const slot = await tx.complianceDoc.findFirst({
    where: { id: docId, orgId, archivedAt: null },
    select: { subjectType: true, category: true },
  });
  if (!slot) {
    return { ok: false, refusal: { code: "not-found", status: 404 } };
  }
  if (isInternalCategory(slot.subjectType, slot.category)) {
    return {
      ok: false,
      refusal: {
        code: "category-internal",
        status: 422,
        detail: { route: "/api/safety/accidents/[id]/police-report" },
      },
    };
  }
  const result = await tx.complianceDoc.updateMany({
    where: { id: docId, orgId, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  if (result.count === 0) {
    return { ok: false, refusal: { code: "not-found", status: 404 } };
  }
  return { ok: true };
}

/**
 * The inverse of archiveSlot (L5-F1/G1): un-tombstones a slot so its category
 * and version history are reachable again. count===0 is a 404 (already
 * active, another org's, or missing — same discipline as archiveSlot). If the
 * category was RE-CREATED while this slot sat archived (a new upload minted a
 * fresh active slot for the same subject+category), restoring this one would
 * collide with the active partial unique index — classified here as 409
 * category-active via isUniqueViolation, never a raw 500.
 */
export async function restoreSlot(
  tx: Prisma.TransactionClient,
  orgId: string,
  docId: string
): Promise<ComplianceArchiveResult> {
  const slot = await tx.complianceDoc.findFirst({
    // prisma-not-ok: restore intentionally selects archived (non-null) rows.
    where: { id: docId, orgId, archivedAt: { not: null } },
    select: { subjectType: true, category: true },
  });
  if (!slot) {
    return { ok: false, refusal: { code: "not-found", status: 404 } };
  }
  if (isInternalCategory(slot.subjectType, slot.category)) {
    return {
      ok: false,
      refusal: {
        code: "category-internal",
        status: 422,
        detail: { route: "/api/safety/accidents/[id]/police-report" },
      },
    };
  }
  // Panel E1 / L2-F1b (DEFECT_LOG D-2026-0829-2, class C-7 recurring
  // D-2026-0804-1): this `updateMany` can raise a unique violation (the
  // active-slot partial unique) and the catch below returns a 409 refusal
  // WITHOUT re-throwing — a caught error still poisons the caller's open
  // transaction (25P02 on every later statement) unless a SAVEPOINT
  // isolates it. Pattern: src/lib/inbox/pipeline-alarms.ts:114-148.
  await tx.$executeRaw`SAVEPOINT restore_slot`;
  try {
    // archivedAt is nullable, but {not:null} = "is archived" is exactly the
    // intended predicate here (the mirror of archiveSlot's `archivedAt: null`
    // = "is active").
    const result = await tx.complianceDoc.updateMany({
      // prisma-not-ok: archivedAt is nullable; excluding NULL (active) rows is intended
      where: { id: docId, orgId, archivedAt: { not: null } },
      data: { archivedAt: null },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT restore_slot`;
    if (result.count === 0) {
      return { ok: false, refusal: { code: "not-found", status: 404 } };
    }
    return { ok: true };
  } catch (error) {
    if (isUniqueViolation(error)) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT restore_slot`;
      return { ok: false, refusal: { code: "category-active", status: 409 } };
    }
    throw error;
  }
}
