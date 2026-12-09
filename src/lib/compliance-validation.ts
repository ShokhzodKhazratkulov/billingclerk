import { z } from "zod";
import { INSPECTION_STATUSES } from "@/lib/inspection-shared";
import { dateStringOrEmpty } from "@/lib/validation-drivers";
import {
  CDL_CLASSES,
  CDL_ENDORSEMENTS,
  COMPLIANCE_SUBJECT_TYPES,
  complianceDocClass,
} from "@/lib/compliance/catalog";
import { EXPIRING_SCOPES } from "@/lib/compliance-shared";

/** Query boundary for the fleet-wide expiring-document reader.
 *  scope="due" (FND-2, spec §4.5) IGNORES `days` server-side — it widens the
 *  window to the widest resolved lead day itself, never a client value
 *  (C-2). Default "window" keeps every existing caller byte-identical. */
export const complianceExpiringQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  includeInactive: z
    .enum(["0", "1"])
    .default("0")
    .transform((value) => value === "1"),
  scope: z.enum(EXPIRING_SCOPES).default("window"),
});

/** Query boundary for one driver's DOT audit package. */
export const complianceExportQuerySchema = z.object({
  driverId: z.string().min(1, "driverId is required").max(100),
});

/** Query boundary for the org-wide inspection collection. */
export const inspectionsIndexQuerySchema = z
  .object({
    status: z.enum(INSPECTION_STATUSES).optional(),
    driverId: z.string().min(1).max(100).optional(),
    loadId: z.string().min(1).max(100).optional(),
    cursor: z.string().min(1).max(100).optional(),
    take: z.coerce.number().int().min(1).max(100).default(50),
    includeVoided: z
      .enum(["0", "1"])
      .default("0")
      .transform((value) => value === "1"),
  })
  .refine((value) => value.status !== "Voided" || value.includeVoided, {
    message: "includeVoided=1 is required when status=Voided",
    path: ["includeVoided"],
  });

/**
 * The FIELDS a compliance version carries — shared by the metadata-only JSON
 * POST, the [id]/versions supersede-and-add POST, and the upload route's
 * (multipart) text parts.
 *
 * `fileKey` is DELIBERATELY NOT here (audit #1) — the SAME reason
 * DriverDocument's schemas omitted it, back when that table existed
 * (src/lib/validation.ts, the comment block this file's schemas replace;
 * DriverDocument itself: client stopped selecting it in release 1, PR #435;
 * table dropped in release 2, migration 20260829160000): a storage pointer is
 * never client-writable. Row-scope is not pointer-scope; the upload route
 * mints the key server-side and passes it to write.ts as a function argument
 * only.
 */
// G4/L5-F5: `.min(1)` on every optional text field. Without it "" passes zod,
// then fails ComplianceDocVersion_text_check (length BETWEEN 1 AND N) as a
// raw 23514 — a route's bare catch turns that into an opaque 500 instead of
// the 400 the caller's mistake deserves. `.optional().nullable()` still
// allows the field to be omitted or explicitly null.
const complianceFieldsSchema = z.object({
  issuedOn: dateStringOrEmpty,
  expiresOn: dateStringOrEmpty,
  signedOn: dateStringOrEmpty,
  documentNumber: z.string().min(1).max(120).optional().nullable(),
  issuingAuthority: z.string().min(1).max(120).optional().nullable(),
  cdlClass: z.enum(CDL_CLASSES).optional().nullable(),
  cdlEndorsements: z.array(z.enum(CDL_ENDORSEMENTS)).max(6).optional(),
  notes: z.string().min(1).max(2000).optional().nullable(),
  filename: z.string().min(1).max(300).optional().nullable(),
});

/** Body of POST /api/compliance/documents (JSON, metadata-only create). Names
 *  the subject explicitly (a slot may not exist yet), unlike
 *  complianceVersionCreateSchema below, which targets an ALREADY-known slot. */
export const complianceDocCreateSchema = z
  .object({
    subjectType: z.enum(COMPLIANCE_SUBJECT_TYPES),
    driverId: z.string().min(1).max(100).optional(),
    truckId: z.string().min(1).max(100).optional(),
    trailerId: z.string().min(1).max(100).optional(),
    category: z.string().min(1).max(60),
  })
  .merge(complianceFieldsSchema)
  .refine(
    (value) => {
      if (value.subjectType === "Driver") return Boolean(value.driverId) && !value.truckId && !value.trailerId;
      if (value.subjectType === "Truck") return Boolean(value.truckId) && !value.driverId && !value.trailerId;
      if (value.subjectType === "Trailer") return Boolean(value.trailerId) && !value.driverId && !value.truckId;
      return !value.driverId && !value.truckId && !value.trailerId; // Org
    },
    { message: "Exactly one subject id must match subjectType", path: ["subjectType"] }
  )
  // L4-F2/B5: a curl client must meet the same rule write.ts STEP 1 enforces
  // (validateComplianceShape) — an unknown pair is left to that server check
  // (complianceDocClass returns null, so this refine passes it through).
  .refine(
    (value) => complianceDocClass(value.subjectType, value.category) !== "Agreement" || Boolean(value.signedOn),
    { message: "A signed date is required for this agreement", path: ["signedOn"] }
  );

/** Body of POST /api/compliance/documents/[id]/versions — the slot (and thus
 *  its subject + category) is already known from :id, so only the fields
 *  travel. Also the metadata half of the upload route's multipart body. */
export const complianceVersionCreateSchema = complianceFieldsSchema;

/** Body of PATCH /api/compliance/documents/[id] — archive OR restore
 *  (L5-F1/G1: restore is the inverse of archive, same route, same admin-only
 *  gate). `.strict()` still closes the trust boundary against an unexpected
 *  payload. */
export const complianceDocArchiveSchema = z.object({ archived: z.boolean() }).strict();

/** Query boundary for GET /api/compliance/documents. `includeArchived=1`
 *  (L4-F4/G1) opts the slots table INTO archived rows for the read-only
 *  history view; export and expiring readers never send it. */
export const complianceDocsQuerySchema = z
  .object({
    subjectType: z.enum(COMPLIANCE_SUBJECT_TYPES),
    driverId: z.string().min(1).max(100).optional(),
    truckId: z.string().min(1).max(100).optional(),
    trailerId: z.string().min(1).max(100).optional(),
    includeArchived: z
      .enum(["0", "1"])
      .default("0")
      .transform((value) => value === "1"),
  })
  .refine(
    (value) => {
      if (value.subjectType === "Driver") return Boolean(value.driverId);
      if (value.subjectType === "Truck") return Boolean(value.truckId);
      if (value.subjectType === "Trailer") return Boolean(value.trailerId);
      return true; // Org — no id
    },
    { message: "Missing subject id for subjectType", path: ["subjectType"] }
  );
