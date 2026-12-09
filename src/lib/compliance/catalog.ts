/**
 * THE compliance catalog: which document categories exist, for which subject,
 * in which class, and what each one's default alert lead time is.
 *
 * ZERO-SERVER-IMPORT MODULE. It imports nothing at all — not `server-only`, not
 * `@prisma/client`, not `date-utils`. `compliance-expiring.ts` cannot serve this
 * role: it does `import "server-only"` and `import { withOrg }` (that file's
 * :1-3), so a `"use client"` component importing from it breaks `npm run build`
 * with "Can't resolve 'dns'" while `tsc` and `vitest` stay green — defect class
 * C-8 (docs/DEFECT_LOG.md:491). The compliance page, the driver profile, the
 * version drawer and the nav badge all render category LABELS, so they must be
 * able to ask this module without dragging Prisma into the browser bundle.
 * catalog.zero-import.test.ts asserts the property on the whole transitive
 * import graph, and `npm run build` is the only gate that catches a regression.
 *
 * ── Why the vocabulary is keyed by (subject, category), not by category ──────
 *
 * `W9` is a DRIVER agreement and — from SAF-3 — an ORG document; `Other` appears
 * under both subjects. A `Record<Category, DocClass>` is therefore literally
 * unrepresentable, and two independent lists (subjects × categories) would admit
 * ('Org', 'CDL'). Membership is declared ONCE, here, as a set of
 * (subjectType, category, docClass) TRIPLES, and the DB constraint
 * `ComplianceDoc_catalog_check` mirrors this list exactly.
 *
 * ── Lockstep ────────────────────────────────────────────────────────────────
 *
 * compliance-catalog-lockstep.test.ts parses the LATEST migration that DEFINES
 * ComplianceDoc_catalog_check and asserts SET EQUALITY with CATALOG_TRIPLE_KEYS
 * — the settlement-kinds.test.ts pattern (that file's :32-35). SAF-3 (org
 * registrations) and FLT-1 (unit categories) widened BOTH sides in one PR
 * (20260828180000), by DROP + re-ADD of the CHECK, never by an in-place edit of
 * a shipped migration. C-24 (docs/DEFECT_LOG.md:1025).
 *
 * ── What is deliberately NOT here ───────────────────────────────────────────
 *
 * SSN and FEIN. QuickManage carries both (OBSERVED 145-147). This repo's
 * standing policy is that the TMS holds NO tax columns — the
 * `Driver.qboVendorId` comment says it outright (prisma/schema.prisma:1636-1641,
 * "Tax id/EIN is filled INSIDE QBO by the accountant") — and an SSN-image
 * category is breach liability for zero operational value.
 */

export const COMPLIANCE_SUBJECT_TYPES = ["Driver", "Truck", "Trailer", "Org"] as const;
export type ComplianceSubjectType = (typeof COMPLIANCE_SUBJECT_TYPES)[number];

/**
 * Document  — a credential that EXPIRES. expiresOn is REQUIRED
 *             (ComplianceDocVersion_expiry_required_check).
 * Agreement — evidence of a SIGNATURE. signedOn is REQUIRED
 *             (ComplianceDocVersion_agreement_signed_check); an expiry is
 *             optional (a time-boxed Clearinghouse consent carries one).
 * Filing    — a dated instrument that neither expires nor is signed by us: an
 *             MC certificate, a BOC-3, Articles of Incorporation, a title, a
 *             lease, a miscellany. NEITHER date is required, BOTH stay legal.
 *             Both shipped CHECKs are written `"docClass" <> 'X' OR ...`, so
 *             'Filing' satisfies them vacuously with no constraint edit — see
 *             20260828180000's header. A Filing that DOES carry an expiresOn
 *             still alerts: dq-status.ts:98-110 branches on the value, never on
 *             the class.
 */
export const COMPLIANCE_DOC_CLASSES = ["Document", "Agreement", "Filing"] as const;
export type ComplianceDocClass = (typeof COMPLIANCE_DOC_CLASSES)[number];

/**
 * One catalog entry. `leadDays` is the DEFAULT alert lead time; FND-2 (tree #2)
 * adds the `compliance.leadDaysByCategory` settings key that may override it,
 * and `EXPIRING_SOON_DAYS` (src/lib/compliance-shared.ts:8) stays the fallback
 * for anything unlisted. Tree #1 reads `leadDays` for the "expires in N days"
 * column only — it sends no email.
 *
 * DISCRIMINATED UNION on `docClass` (DEFECT_LOG C-64 prevention (1)). A
 * `docClass: "Document"` entry MUST carry `renewalBasis` naming the rule or
 * instrument that actually re-issues it — the DB CHECK forces every Document
 * to carry an `expiresOn`, so an author who cannot name a renewal rule is
 * telling you the category is mis-classified, not that the field is optional
 * paperwork. `"Agreement"`/`"Filing"` entries carry NO `renewalBasis` (an
 * excess-property error if one is added — falsify by adding one to a Filing
 * literal below and re-running tsc). This is a REVIEW discipline mechanised
 * only halfway: tsc enforces that a string exists, never that it is TRUE —
 * whether the cited rule really re-issues the record is a human judgment on
 * every new Document triple (C-64 prevention (2)).
 */
interface ComplianceDocumentSpec {
  readonly subjectType: ComplianceSubjectType;
  readonly category: string;
  readonly docClass: "Document";
  readonly label: string;
  readonly leadDays: number;
  readonly requiresConsent: string | null;
  /** The rule or instrument that re-issues this record, e.g. `"§391.45 MEC
   *  ≤ 24 months"` or `"policy term"`. `"OPEN — ..."` is the honest string
   *  for a category the panel deferred to the owner (C-64 prevention (3)) —
   *  never invent a rule to satisfy the type. */
  readonly renewalBasis: string;
  /** Product-owned internal records are non-renewing Filing/Agreement rows;
   * a Document may never hide a renewal obligation behind an internal flag. */
  readonly internal?: never;
}

interface ComplianceNonDocumentSpec {
  readonly subjectType: ComplianceSubjectType;
  readonly category: string;
  readonly docClass: "Agreement" | "Filing";
  readonly label: string;
  readonly leadDays: number;
  /**
   * The agreement whose SIGNED current version this category requires before a
   * version of it may be written. Server-enforced in write.ts (C-2); the UI only
   * mirrors it. Null = no consent precondition.
   */
  readonly requiresConsent: string | null;
  /** Filed only by the product route that owns the evidenced record. */
  readonly internal?: true;
}

export type ComplianceCategorySpec = ComplianceDocumentSpec | ComplianceNonDocumentSpec;

/**
 * THE list. Every triple here appears in ComplianceDoc_catalog_check and vice
 * versa. Ordering is the render order on each subject tab, so a reader of this
 * file can predict the screen.
 */
export const COMPLIANCE_CATALOG: readonly ComplianceCategorySpec[] = [
  // ── Driver · Documents ────────────────────────────────────────────────────
  { subjectType: "Driver", category: "CDL",                   docClass: "Document",  label: "CDL",                          leadDays: 60, requiresConsent: null, renewalBasis: "state CDL term" },
  { subjectType: "Driver", category: "MedicalCard",           docClass: "Document",  label: "Medical card",                 leadDays: 45, requiresConsent: null, renewalBasis: "§391.45 MEC ≤ 24 months" },
  // NRCME and DrugTestPreEmployment MOVE to 'Filing' here (follow-up to the
  // tree-2 panel's deferred item, migration 20260829160100; DEFECT_LOG C-64,
  // D-2026-0829-3): both were 'Document', which REQUIRES expiresOn
  // (ComplianceDocVersion_expiry_required_check). The NRCME slot is the note
  // that the examiner who performed the exam was on the National Registry AT
  // THE TIME of that exam (§391.23(m)(2)) — it is re-done for EACH new
  // medical examiner's certificate and retained per §391.51(d)(8), but
  // carries no expiry of its own; the driver's separate MedicalCard slot
  // above carries the renewal cycle. The pre-employment drug test
  // (§382.301) is ONCE PER HIRE, not a recurring obligation. Neither has a
  // date a REQUIRED-expiry CHECK can honestly demand, so requiring one made
  // both unfileable without a fabricated date — the same MCCertificate shape
  // 20260828180000 fixed for Org filings. A date stays legal on either if a
  // carrier records one. LEAD DAYS UNCHANGED (panel ruling F3): a Filing's
  // lead days apply only when a row IS dated, so a tenant who dates a row
  // keeps exactly today's alert behaviour; only undated rows change, from
  // unfileable to fileable.
  { subjectType: "Driver", category: "NRCME",                 docClass: "Filing",    label: "NRCME examiner record",        leadDays: 45, requiresConsent: null },
  { subjectType: "Driver", category: "DrugTestPreEmployment", docClass: "Filing",    label: "Pre-employment drug test",     leadDays: 30, requiresConsent: null },
  { subjectType: "Driver", category: "MVR",                   docClass: "Document",  label: "MVR",                          leadDays: 30, requiresConsent: "MvrConsent", renewalBasis: "§391.25 annual" },
  { subjectType: "Driver", category: "ClearinghouseQuery",    docClass: "Document",  label: "Clearinghouse query",          leadDays: 30, requiresConsent: "ClearinghouseConsent", renewalBasis: "§382.701(b) annual limited query" },
  { subjectType: "Driver", category: "PSP",                   docClass: "Document",  label: "PSP report",                   leadDays: 30, requiresConsent: "PspConsent", renewalBasis: "OPEN — no re-issuance rule of its own (C-64 instance candidate, owner to rule Filing vs carrier policy)" },
  { subjectType: "Driver", category: "Insurance",             docClass: "Document",  label: "Insurance",                    leadDays: 30, requiresConsent: null, renewalBasis: "policy term" },
  { subjectType: "Driver", category: "Immigration",           docClass: "Document",  label: "Work authorization",           leadDays: 90, requiresConsent: null, renewalBasis: "OPEN — depends on the instrument (no expiry for a citizen/LPR I-9; EAD/I-94 carry their own term, §274a reverification) — owner to rule" },
  { subjectType: "Driver", category: "Other",                 docClass: "Filing",    label: "Other document",               leadDays: 0,  requiresConsent: null },
  // ── Driver · Agreements ───────────────────────────────────────────────────
  { subjectType: "Driver", category: "EmploymentApplication",         docClass: "Agreement", label: "Employment application",       leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "HosAgreement",                  docClass: "Agreement", label: "Hours-of-service agreement",   leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "MvrConsent",                    docClass: "Agreement", label: "MVR consent",                  leadDays: 0, requiresConsent: null },
  // Time-boxed: the driver's limited-query consent names the period it
  // covers, so an expiresOn is legitimate and must actually alert (L1-F1).
  { subjectType: "Driver", category: "ClearinghouseConsent",          docClass: "Agreement", label: "Clearinghouse consent",        leadDays: 30, requiresConsent: null },
  { subjectType: "Driver", category: "PspConsent",                    docClass: "Agreement", label: "PSP consent",                  leadDays: 0, requiresConsent: null },
  // FMCSA rescinded the annual §391.27 Certification of Violations
  // requirement in May 2022 — it is no longer a renewing obligation, so
  // leadDays stays 0 (kept as an optional file item, not an alerting one).
  // An expiry is still LEGAL to record if a carrier's own policy renews it
  // (L1-F1: expiry on an Agreement is optional, never forbidden).
  { subjectType: "Driver", category: "CertificationOfViolations",     docClass: "Agreement", label: "Certification of violations",  leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "DirectDeposit",                 docClass: "Agreement", label: "Direct deposit authorization", leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "W9",                            docClass: "Agreement", label: "W-9",                          leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "IcAgreement",                   docClass: "Agreement", label: "Independent contractor agreement", leadDays: 0, requiresConsent: null },
  { subjectType: "Driver", category: "DrugAlcoholPolicyAck",          docClass: "Agreement", label: "Drug & alcohol policy acknowledgement", leadDays: 0, requiresConsent: null },
  // Exists so SAF-4b has a server-checkable precondition for a driver
  // chargeback. That cross-slice dependency is the point, not an accident.
  { subjectType: "Driver", category: "DamageChargebackAuthorization", docClass: "Agreement", label: "Damage chargeback authorization", leadDays: 0, requiresConsent: null },
  // ── Org · SAF-3 carrier registrations ─────────────────────────────────────
  // Expiring first (render order). Lead days per the plan's proposal
  // (QUICKMANAGE_IMPLEMENTATION_PLAN.md:410-414); the owner confirms in §9.
  { subjectType: "Org", category: "UCR",                    docClass: "Document",  label: "UCR registration",            leadDays: 45, requiresConsent: null, renewalBasis: "annual (calendar year)" },
  { subjectType: "Org", category: "HVUT2290",               docClass: "Document",  label: "HVUT Form 2290 (company)",    leadDays: 60, requiresConsent: null, renewalBasis: "annual, period Jul 1–Jun 30" },
  { subjectType: "Org", category: "MCS150",                 docClass: "Document",  label: "MCS-150 biennial update",     leadDays: 45, requiresConsent: null, renewalBasis: "§390.19 biennial update" },
  { subjectType: "Org", category: "IRP",                    docClass: "Document",  label: "IRP account",                 leadDays: 45, requiresConsent: null, renewalBasis: "annual registration year" },
  { subjectType: "Org", category: "IFTALicense",            docClass: "Document",  label: "IFTA license",                leadDays: 45, requiresConsent: null, renewalBasis: "annual (calendar year)" },
  { subjectType: "Org", category: "InsuranceCertificate",   docClass: "Document",  label: "Certificate of insurance",    leadDays: 30, requiresConsent: null, renewalBasis: "policy term" },
  // Non-expiring filings. MCCertificate MOVES here from tree 1's 'Document'
  // (spec §0.3): FMCSA operating authority does not expire, so requiring an
  // expiry made the category unfileable. ComplianceDoc = 0 rows in production,
  // so the reclassification migrates nothing.
  { subjectType: "Org", category: "MCCertificate",          docClass: "Filing",    label: "MC certificate",              leadDays: 0,  requiresConsent: null },
  { subjectType: "Org", category: "BOC3",                   docClass: "Filing",    label: "BOC-3 process agent",         leadDays: 0,  requiresConsent: null },
  { subjectType: "Org", category: "ArticlesOfIncorporation",docClass: "Filing",    label: "Articles of incorporation",   leadDays: 0,  requiresConsent: null },
  // Product-owned retention record: filed only by the accident route. The one
  // Org slot's versions are pinned by Accident.policeReportVersionId.
  { subjectType: "Org", category: "AccidentReport",          docClass: "Filing",    label: "Accident police report",      leadDays: 0,  requiresConsent: null, internal: true },
  { subjectType: "Org", category: "Other",                  docClass: "Filing",    label: "Other company document",      leadDays: 0,  requiresConsent: null },
  // W-9 is a DOCUMENT CATEGORY, not a tax column (SAF-3, :1053-1056): it files
  // the form the broker asks for and adds no tax field to any model, so the
  // standing no-tax-columns policy (schema:1647-1652) is intact. It is signed,
  // exactly like the driver W-9 above — same string, different subject,
  // different class. This pair is WHY the vocabulary is keyed by triples.
  { subjectType: "Org", category: "W9",                     docClass: "Agreement", label: "W-9",                         leadDays: 0,  requiresConsent: null },
  // ── Truck · FLT-1 v1 ──────────────────────────────────────────────────────
  // HVUT 2290, the IRP cab card and the IFTA decal are POWER-UNIT documents and
  // appear ONLY here, never under Trailer: the stamped Schedule 1 is per-VIN on
  // the tractor of a >=55,000 lb combination, which a loaded stinger is
  // (QUICKMANAGE_IMPLEMENTATION_PLAN.md:1471-1475, the BEAT over QuickManage's
  // company-level 2290).
  { subjectType: "Truck",   category: "Registration",     docClass: "Document", label: "Registration / cab card", leadDays: 30, requiresConsent: null, renewalBasis: "state registration term" },
  { subjectType: "Truck",   category: "AnnualInspection", docClass: "Document", label: "Annual inspection",       leadDays: 30, requiresConsent: null, renewalBasis: "§396.17 annual" },
  { subjectType: "Truck",   category: "Insurance",        docClass: "Document", label: "Insurance",               leadDays: 30, requiresConsent: null, renewalBasis: "policy term" },
  { subjectType: "Truck",   category: "IrpCabCard",       docClass: "Document", label: "IRP cab card",            leadDays: 45, requiresConsent: null, renewalBasis: "annual with IRP" },
  { subjectType: "Truck",   category: "IftaDecal",        docClass: "Document", label: "IFTA decal",              leadDays: 30, requiresConsent: null, renewalBasis: "annual decal" },
  { subjectType: "Truck",   category: "Form2290",         docClass: "Document", label: "HVUT Form 2290 (unit)",   leadDays: 60, requiresConsent: null, renewalBasis: "annual Schedule 1" },
  { subjectType: "Truck",   category: "Lease",            docClass: "Filing",   label: "Lease",                   leadDays: 0,  requiresConsent: null },
  { subjectType: "Truck",   category: "Title",            docClass: "Filing",   label: "Title",                   leadDays: 0,  requiresConsent: null },
  { subjectType: "Truck",   category: "Other",            docClass: "Filing",   label: "Other unit document",     leadDays: 0,  requiresConsent: null },
  // ── Trailer · FLT-1 v1 ────────────────────────────────────────────────────
  { subjectType: "Trailer", category: "Registration",     docClass: "Document", label: "Registration",            leadDays: 30, requiresConsent: null, renewalBasis: "state registration term" },
  { subjectType: "Trailer", category: "AnnualInspection", docClass: "Document", label: "Annual inspection",       leadDays: 30, requiresConsent: null, renewalBasis: "§396.17 annual" },
  { subjectType: "Trailer", category: "Insurance",        docClass: "Document", label: "Insurance",               leadDays: 30, requiresConsent: null, renewalBasis: "policy term" },
  { subjectType: "Trailer", category: "Lease",            docClass: "Filing",   label: "Lease",                   leadDays: 0,  requiresConsent: null },
  { subjectType: "Trailer", category: "Title",            docClass: "Filing",   label: "Title",                   leadDays: 0,  requiresConsent: null },
  { subjectType: "Trailer", category: "Other",            docClass: "Filing",   label: "Other unit document",     leadDays: 0,  requiresConsent: null },
] as const;


/** Valid CDL classes; mirrors ComplianceDocVersion_cdlClass_check. */
export const CDL_CLASSES = ["A", "B", "C"] as const;
export type CdlClass = (typeof CDL_CLASSES)[number];

/** Valid endorsements; mirrors ComplianceDocVersion_endorsements_check. */
export const CDL_ENDORSEMENTS = ["H", "N", "T", "P", "S", "X"] as const;
export type CdlEndorsement = (typeof CDL_ENDORSEMENTS)[number];

// ── Derived lookups. Built ONCE, exported as functions so no consumer builds a
//    second index and drifts (C-17). ───────────────────────────────────────────

const KEY = (subjectType: string, category: string) => `${subjectType}:${category}`;

const BY_KEY: ReadonlyMap<string, ComplianceCategorySpec> = new Map(
  COMPLIANCE_CATALOG.map((spec) => [KEY(spec.subjectType, spec.category), spec])
);

/** The catalog entry for a subject+category, or null when the pair is not in the
 *  vocabulary. Callers MUST branch on null — never `?? someDefault`, which would
 *  invent a class for a category the database will refuse anyway. */
export function complianceSpec(
  subjectType: string,
  category: string
): ComplianceCategorySpec | null {
  return BY_KEY.get(KEY(subjectType, category)) ?? null;
}

export function isComplianceSubjectType(value: unknown): value is ComplianceSubjectType {
  return typeof value === "string" && (COMPLIANCE_SUBJECT_TYPES as readonly string[]).includes(value);
}

/** True only for a pair the catalog actually declares. Membership is declared
 *  explicitly, never as the complement of another set (C-24/C-25). */
export function isComplianceCategory(subjectType: string, category: string): boolean {
  return BY_KEY.has(KEY(subjectType, category));
}

export function isComplianceDocClass(value: unknown): value is ComplianceDocClass {
  return typeof value === "string" && (COMPLIANCE_DOC_CLASSES as readonly string[]).includes(value);
}

/** THE class for a pair. Null when the pair is not in the catalog — the caller
 *  turns that into a 400, and never guesses. */
export function complianceDocClass(
  subjectType: string,
  category: string
): ComplianceDocClass | null {
  return complianceSpec(subjectType, category)?.docClass ?? null;
}

/** Render order for one subject's tab. */
export function categoriesForSubject(
  subjectType: ComplianceSubjectType
): readonly ComplianceCategorySpec[] {
  return COMPLIANCE_CATALOG.filter((spec) => spec.subjectType === subjectType);
}

/** One resolver for the product-owned category flag (C-17). */
export function isInternalCategory(subjectType: string, category: string): boolean {
  return complianceSpec(subjectType, category)?.internal === true;
}

/** The consent→query map. MVR→MvrConsent, ClearinghouseQuery→ClearinghouseConsent,
 *  PSP→PspConsent. Read by write.ts SERVER-side before any row is created and by
 *  dq-status.ts for the badge; the UI mirror is never the enforcement (C-2). */
export function consentCategoryFor(
  subjectType: string,
  category: string
): string | null {
  return complianceSpec(subjectType, category)?.requiresConsent ?? null;
}

/** Default alert lead days for a pair. FND-2's settings key overrides this;
 *  EXPIRING_SOON_DAYS is the fallback for anything unlisted. */
export function defaultLeadDays(subjectType: string, category: string): number | null {
  return complianceSpec(subjectType, category)?.leadDays ?? null;
}

/**
 * Every catalog triple as "SubjectType:Category:DocClass" — the exact strings
 * ComplianceDoc_catalog_check enumerates. Exported for the lockstep test and
 * for nothing else; do not build a second index off it (C-17).
 */
export const CATALOG_TRIPLE_KEYS: readonly string[] = COMPLIANCE_CATALOG.map(
  (spec) => `${spec.subjectType}:${spec.category}:${spec.docClass}`
);

export function complianceLabel(subjectType: string, category: string): string | null {
  return complianceSpec(subjectType, category)?.label ?? null;
}

export function isCdlClass(value: unknown): value is CdlClass {
  return typeof value === "string" && (CDL_CLASSES as readonly string[]).includes(value);
}

export function isCdlEndorsement(value: unknown): value is CdlEndorsement {
  return typeof value === "string" && (CDL_ENDORSEMENTS as readonly string[]).includes(value);
}
