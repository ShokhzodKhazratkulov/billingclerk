// Split for the LOC ceiling ratchet (docs/ENGINEERING_STANDARDS.md "Limits");
// the load-domain schema tests (customerCreateSchema, driverCreateSchema,
// loadCreateSchema, paymentMethod enum, pickupDate ×2, loadFormSchema VIN,
// loadFormSchema.paymentMethod) moved to ./validation.loads.test.ts.
import { describe, it, expect } from "vitest";
import {
  loadCreateSchema,
  loadUpdateSchema,
  settingSchema,
  parsedDocumentSchema,
  orgUpdateSchema,
  driverCreateSchema,
  complianceDocCreateSchema,
  complianceVersionCreateSchema,
  complianceDocArchiveSchema,
  complianceDocsQuerySchema,
  inspectionLinkCreateSchema,
  inspectionSaveSchema,
  inspectionDamageCreateSchema,
  inspectionVoidSchema,
  expenseSummaryQuerySchema,
  parseDocumentKind,
  DOCUMENT_KINDS,
  INVOICE_STATUSES,
  inviteSchema,
} from "./validation";
import { CLIENT_SETTABLE_INVOICE_STATUSES } from "./invoice-status";

// A storage pointer (logoKey / fileKey) is NEVER client-writable — accepting one
// is a cross-tenant file-read IDOR (row-scope ≠ pointer-scope): a caller could
// point their own row at ANOTHER org's stored object and read it via the serve
// route. The schemas OMIT the field entirely; zod strips unknown keys, so a
// supplied pointer never reaches the DB write. These are the regression tests
// that fail loudly if a future "convenience" edit re-admits the field (e.g. a
// lazy .passthrough() or a re-added property). See prelaunch audit #1 (fileKey)
// and #17 (logoKey).
describe("storage-pointer IDOR — schemas strip client-supplied keys", () => {
  it("orgUpdateSchema strips a client-supplied logoKey (audit #17)", () => {
    const parsed = orgUpdateSchema.parse({
      name: "Acme",
      logoKey: "documents/org-branding/OTHER_ORG/2026/evil-key",
    });
    expect(parsed).not.toHaveProperty("logoKey");
  });

  it("complianceDocCreateSchema strips a client-supplied fileKey (audit #1) — the field does not exist on the schema at all", () => {
    const parsed = complianceDocCreateSchema.parse({
      subjectType: "Driver",
      driverId: "drv_1",
      category: "CDL",
      expiresOn: "2027-01-01",
      fileKey: "documents/compliance-docs/OTHER_ORG/2026/07/evil-key",
    });
    expect(parsed).not.toHaveProperty("fileKey");
  });

  it("complianceVersionCreateSchema strips a client-supplied fileKey the same way", () => {
    const parsed = complianceVersionCreateSchema.parse({
      expiresOn: "2027-01-01",
      fileKey: "documents/compliance-docs/OTHER_ORG/2026/07/evil-key",
    });
    expect(parsed).not.toHaveProperty("fileKey");
  });

  it("loadUpdateSchema rejects a client-supplied sourceDocumentKey (set once at ingest, never re-pointed via PUT)", () => {
    const parsed = loadUpdateSchema.safeParse({
      id: "load_1",
      sourceDocumentKey: "documents/OTHER_ORG/2026/07/evil-key",
    });
    expect(parsed.success).toBe(false);
  });

  it("loadCreateSchema still accepts sourceDocumentKey (the legit /api/upload round-trip — namespace-validated at the loads POST)", () => {
    const r = loadCreateSchema.safeParse({
      customerName: "Acme",
      sourceDocumentKey: "documents/OWN_ORG/2026/07/uuid-ratecon.pdf",
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.sourceDocumentKey).toBeDefined();
  });

  // Phase 1a delivery gap: brokerEmail is a loose string at this API boundary
  // too (not .email()) — a malformed OCR-prefilled email edited-or-not by the
  // reviewer must never 400 the whole load create; resolveCustomerId is the
  // layer that actually validates format and silently drops garbage.
  it("loadCreateSchema accepts a brokerEmail string, loose (not format-validated here)", () => {
    expect(loadCreateSchema.safeParse({ customerName: "Acme", brokerEmail: "ap@acme.com" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ customerName: "Acme", brokerEmail: "not-an-email" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ customerName: "Acme", brokerEmail: null }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ customerName: "Acme" }).success).toBe(true);
  });

  it("complianceDocCreateSchema still accepts the metadata-only shape (a driver Document category)", () => {
    const r = complianceDocCreateSchema.safeParse({
      subjectType: "Driver",
      driverId: "drv_1",
      category: "MedicalCard",
      filename: "card.pdf",
      expiresOn: "2027-01-01",
      notes: "renewed",
    });
    expect(r.success).toBe(true);
  });

  it("compliance schemas reject malformed dates", () => {
    expect(complianceDocCreateSchema.safeParse({
      subjectType: "Driver",
      driverId: "drv_1",
      category: "CDL",
      expiresOn: "not-a-date",
    }).success).toBe(false);
    expect(complianceVersionCreateSchema.safeParse({
      expiresOn: "not-a-date",
    }).success).toBe(false);
  });

  it("complianceDocCreateSchema rejects a subject id that doesn't match subjectType", () => {
    expect(complianceDocCreateSchema.safeParse({
      subjectType: "Org",
      driverId: "drv_1", // Org subjects carry no unit/driver id
      category: "MCCertificate",
      expiresOn: "2027-01-01",
    }).success).toBe(false);
  });

  it("complianceDocArchiveSchema requires `archived` (G1: archive OR restore, same route) and rejects an unexpected field", () => {
    expect(complianceDocArchiveSchema.safeParse({ archived: true }).success).toBe(true);
    expect(complianceDocArchiveSchema.safeParse({ archived: false }).success).toBe(true);
    expect(complianceDocArchiveSchema.safeParse({}).success).toBe(false);
    expect(complianceDocArchiveSchema.safeParse({ archived: true, reason: "no longer needed" }).success).toBe(false);
  });

  it("complianceDocsQuerySchema requires the matching subject id except for Org, and defaults includeArchived to false", () => {
    expect(complianceDocsQuerySchema.safeParse({ subjectType: "Driver" }).success).toBe(false);
    expect(complianceDocsQuerySchema.safeParse({ subjectType: "Driver", driverId: "drv_1" }).success).toBe(true);
    expect(complianceDocsQuerySchema.safeParse({ subjectType: "Org" }).success).toBe(true);
    const parsed = complianceDocsQuerySchema.parse({ subjectType: "Org" });
    expect(parsed.includeArchived).toBe(false);
    const withArchived = complianceDocsQuerySchema.parse({ subjectType: "Org", includeArchived: "1" });
    expect(withArchived.includeArchived).toBe(true);
  });

  it("complianceDocCreateSchema requires signedOn for an Agreement category (B5/L4-F2) — a curl client meets the same rule write.ts enforces", () => {
    expect(
      complianceDocCreateSchema.safeParse({
        subjectType: "Driver",
        driverId: "drv_1",
        category: "W9", // Agreement
      }).success
    ).toBe(false);
    expect(
      complianceDocCreateSchema.safeParse({
        subjectType: "Driver",
        driverId: "drv_1",
        category: "W9",
        signedOn: "2026-01-01",
      }).success
    ).toBe(true);
  });

  it("complianceDocCreateSchema does not require signedOn for a Document category (only Agreements)", () => {
    expect(
      complianceDocCreateSchema.safeParse({
        subjectType: "Driver",
        driverId: "drv_1",
        category: "CDL",
        expiresOn: "2027-01-01",
      }).success
    ).toBe(true);
  });

  it.each(["documentNumber", "issuingAuthority", "notes", "filename"] as const)(
    "complianceVersionCreateSchema rejects an EMPTY STRING for %s (G4/L5-F5) — never a 500 at the DB text_check",
    (field) => {
      expect(complianceVersionCreateSchema.safeParse({ [field]: "" }).success).toBe(false);
      expect(complianceVersionCreateSchema.safeParse({ [field]: "a value" }).success).toBe(true);
      expect(complianceVersionCreateSchema.safeParse({}).success).toBe(true); // omitted is still fine
    }
  );
});

describe("inspection schemas (eBOL v1)", () => {
  it("inspectionLinkCreateSchema accepts a valid mint request, rejects a bad phase", () => {
    expect(inspectionLinkCreateSchema.safeParse({ loadId: "load_1", phase: "Pickup" }).success).toBe(true);
    expect(inspectionLinkCreateSchema.safeParse({ loadId: "load_1", phase: "Delivery" }).success).toBe(true);
    expect(inspectionLinkCreateSchema.safeParse({ loadId: "load_1", phase: "pickup" }).success).toBe(false);
    expect(inspectionLinkCreateSchema.safeParse({ loadId: "", phase: "Pickup" }).success).toBe(false);
    expect(inspectionLinkCreateSchema.safeParse({ phase: "Pickup" }).success).toBe(false);
  });

  it("inspectionSaveSchema accepts a partial save (all fields optional)", () => {
    expect(inspectionSaveSchema.safeParse({}).success).toBe(true);
    const r = inspectionSaveSchema.safeParse({
      odometer: 42150,
      conditions: ["Dark", "Rain"],
      comments: "clean overall",
      partyName: "Jane Shipper",
      partyPhone: "555-0100",
      keysCount: 2,
      remotesCount: 1,
      headrestsCount: 4,
    });
    expect(r.success).toBe(true);
  });

  it("inspectionSaveSchema bounds odometer (int, 0..2,000,000)", () => {
    expect(inspectionSaveSchema.safeParse({ odometer: -1 }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ odometer: 2_000_001 }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ odometer: 1.5 }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ odometer: 0 }).success).toBe(true);
    expect(inspectionSaveSchema.safeParse({ odometer: 2_000_000 }).success).toBe(true);
  });

  it("inspectionSaveSchema rejects unknown condition tokens (validated enum array)", () => {
    expect(inspectionSaveSchema.safeParse({ conditions: ["Dark", "Wet"] }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ conditions: [] }).success).toBe(true);
  });

  it("inspectionSaveSchema bounds the counters (int, 0..99) and strings", () => {
    expect(inspectionSaveSchema.safeParse({ keysCount: 100 }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ keysCount: -1 }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ keysCount: 99 }).success).toBe(true);
    expect(inspectionSaveSchema.safeParse({ comments: "x".repeat(2001) }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ partyName: "x".repeat(121) }).success).toBe(false);
    expect(inspectionSaveSchema.safeParse({ partyPhone: "x".repeat(41) }).success).toBe(false);
  });

  it("inspectionDamageCreateSchema accepts a legend code, rejects a non-legend code", () => {
    expect(inspectionDamageCreateSchema.safeParse({ code: "S" }).success).toBe(true);
    expect(inspectionDamageCreateSchema.safeParse({ code: "MS", area: "left front door", note: "deep" }).success).toBe(true);
    expect(inspectionDamageCreateSchema.safeParse({ code: "XX" }).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "s" }).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({}).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", area: "x".repeat(121) }).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", note: "x".repeat(501) }).success).toBe(false);
  });

  it("inspectionDamageCreateSchema — S4 view/x/y are all-three-or-none", () => {
    // No frame fields at all → fine (a plain list-only entry).
    expect(inspectionDamageCreateSchema.safeParse({ code: "S" }).success).toBe(true);
    // The full trio → fine.
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", view: "left", x: 0.5, y: 0.5 }).success
    ).toBe(true);
    // A partial trio (view without x/y, or x/y without view) is rejected —
    // a marker missing a coordinate or a view is meaningless.
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", view: "left" }).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", x: 0.5, y: 0.5 }).success).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", view: "left", x: 0.5 }).success).toBe(
      false
    );
    // view must be one of the 5 canonical frame views.
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", view: "diagonal", x: 0.5, y: 0.5 }).success
    ).toBe(false);
    // x/y must be within 0..1.
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", view: "left", x: 1.5, y: 0.5 }).success
    ).toBe(false);
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", view: "left", x: -0.1, y: 0.5 }).success
    ).toBe(false);
  });

  it("inspectionDamageCreateSchema — the condition anchor survives the parse", () => {
    // Zod STRIPS undeclared keys. A link the client sends and the schema does
    // not declare arrives at the route as undefined, the write is silently
    // anchorless, and every gate downstream still reports green — the failure
    // that made an earlier fix inert against real server data.
    const parsed = inspectionDamageCreateSchema.safeParse({
      code: "S",
      anchorPhotoId: "photo_abc",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.anchorPhotoId).toBe("photo_abc");

    // Explicit null is legal (an anchorless mark), absent is legal.
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", anchorPhotoId: null }).success
    ).toBe(true);
    // Bounded, like every other client-named id on this surface.
    expect(
      inspectionDamageCreateSchema.safeParse({ code: "S", anchorPhotoId: "x".repeat(65) }).success
    ).toBe(false);
    expect(inspectionDamageCreateSchema.safeParse({ code: "S", anchorPhotoId: "" }).success).toBe(
      false
    );
  });

  it("inspectionVoidSchema requires id + a bounded voidReason", () => {
    expect(inspectionVoidSchema.safeParse({ id: "insp_1", voidReason: "wrong vehicle" }).success).toBe(true);
    expect(inspectionVoidSchema.safeParse({ id: "insp_1" }).success).toBe(false);
    expect(inspectionVoidSchema.safeParse({ id: "insp_1", voidReason: "" }).success).toBe(false);
    expect(inspectionVoidSchema.safeParse({ id: "insp_1", voidReason: "x".repeat(501) }).success).toBe(false);
  });

  it("inspection schemas strip client-supplied storage pointers (audit #1)", () => {
    // Same IDOR regression net as the driver-doc/org schemas above: a supplied
    // fileKey / signature key must never reach a DB write through these schemas.
    const saved = inspectionSaveSchema.parse({
      odometer: 1,
      fileKey: "documents/inspections/OTHER_ORG/2026/07/evil.jpg",
      consignorSignatureKey: "documents/inspections/OTHER_ORG/2026/07/evil.png",
    });
    expect(saved).not.toHaveProperty("fileKey");
    expect(saved).not.toHaveProperty("consignorSignatureKey");

    const damage = inspectionDamageCreateSchema.parse({
      code: "S",
      fileKey: "documents/inspections/OTHER_ORG/2026/07/evil.jpg",
    });
    expect(damage).not.toHaveProperty("fileKey");
  });
});

describe("settingSchema", () => {
  it("requires key and value", () => {
    expect(settingSchema.safeParse({ key: "BEDROCK_REGION", value: "us-east-1" }).success).toBe(true);
    expect(settingSchema.safeParse({ key: "BEDROCK_REGION" }).success).toBe(false);
  });
});

describe("driver invitation identity", () => {
  it("requires an explicit driver only for the driver role", () => {
    expect(inviteSchema.safeParse({
      email: "driver@example.com",
      role: "driver",
      driverId: "driver-1",
    }).success).toBe(true);
    expect(inviteSchema.safeParse({
      email: "driver@example.com",
      role: "driver",
    }).success).toBe(false);
    expect(inviteSchema.safeParse({
      email: "office@example.com",
      role: "dispatcher",
      driverId: "driver-1",
    }).success).toBe(false);
  });
});

describe("parsedDocumentSchema", () => {
  it("passes a realistic AI extraction and keeps unknown extras", () => {
    const r = parsedDocumentSchema.safeParse({
      loadNumber: "ABC123",
      customerName: "Acme Logistics LLC",
      grossRate: 1450,
      commodity: "1x SUV",
      somethingExtra: "kept",
    });
    expect(r.success).toBe(true);
  });

  // Phase 1a delivery gap: brokerEmail rides the AI-extraction schema.
  it("accepts a brokerEmail field", () => {
    const r = parsedDocumentSchema.safeParse({ customerName: "Acme", brokerEmail: "ap@acme.com" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.brokerEmail).toBe("ap@acme.com");
  });
  it("accepts a null/absent brokerEmail (the common no-email-on-document case)", () => {
    expect(parsedDocumentSchema.safeParse({ customerName: "Acme", brokerEmail: null }).success).toBe(true);
    expect(parsedDocumentSchema.safeParse({ customerName: "Acme" }).success).toBe(true);
  });
  it("does NOT reject a malformed brokerEmail at THIS layer — deliberately loose", () => {
    // .email() here would fail the WHOLE passthrough object via parseLoose on one
    // garbled OCR field, discarding an otherwise-good parse. Format validation
    // happens downstream at resolveCustomerId instead.
    const r = parsedDocumentSchema.safeParse({ customerName: "Acme", brokerEmail: "not-an-email-at-all" });
    expect(r.success).toBe(true);
  });
});

describe("status/type enums (mirror the DB CHECK constraints)", () => {
  it("loadCreateSchema accepts a valid status, rejects a typo", () => {
    expect(loadCreateSchema.safeParse({ status: "Delivered" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ status: "InTransit" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ status: "Pendng" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ status: "In Transit" }).success).toBe(false); // spaced is NOT the canonical
  });
  it("loadCreateSchema invoiceStatus enum", () => {
    expect(loadCreateSchema.safeParse({ invoiceStatus: "Paid" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ invoiceStatus: "paid" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ invoiceStatus: "Refunded" }).success).toBe(false);
  });
  it("financials.invoiceStatus inside a load create is enum-validated", () => {
    expect(loadCreateSchema.safeParse({ financials: { invoiceStatus: "Sent" } }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ financials: { invoiceStatus: "Posted" } }).success).toBe(false);
  });
  it("driverCreateSchema type + status enums", () => {
    expect(driverCreateSchema.safeParse({ name: "Mike", type: "Owner Operator" }).success).toBe(true);
    expect(driverCreateSchema.safeParse({ name: "Mike", type: "Lease Driver" }).success).toBe(true);
    expect(driverCreateSchema.safeParse({ name: "Mike", type: "owner operator" }).success).toBe(false);
    expect(driverCreateSchema.safeParse({ name: "Mike", status: "Active" }).success).toBe(true);
    expect(driverCreateSchema.safeParse({ name: "Mike", status: "Suspended" }).success).toBe(false);
  });
  it("status/invoiceStatus stay optional (a partial update without them is fine)", () => {
    expect(loadCreateSchema.safeParse({ customerName: "Acme" }).success).toBe(true);
    expect(driverCreateSchema.safeParse({ name: "Mike" }).success).toBe(true);
  });
});

describe("expenseSummaryQuerySchema — from<=to (P-C.2)", () => {
  it("accepts an omitted range (both optional)", () => {
    expect(expenseSummaryQuerySchema.safeParse({}).success).toBe(true);
  });
  it("accepts from <= to and from == to", () => {
    expect(expenseSummaryQuerySchema.safeParse({ from: "2026-01-01", to: "2026-01-31" }).success).toBe(true);
    expect(expenseSummaryQuerySchema.safeParse({ from: "2026-01-15", to: "2026-01-15" }).success).toBe(true);
  });
  it("rejects a reversed range (from > to)", () => {
    expect(expenseSummaryQuerySchema.safeParse({ from: "2026-02-01", to: "2026-01-01" }).success).toBe(false);
  });
  it("rejects a malformed date string", () => {
    expect(expenseSummaryQuerySchema.safeParse({ from: "01/01/2026" }).success).toBe(false);
  });
});

/**
 * Phase C (C-2 server enforcement): "Overdue" is cron-owned. Removing the
 * dropdown option alone is a display-only guard — these pin that BOTH write
 * boundaries reject a client-supplied "Overdue" at the schema (parseOr400 →
 * 400), while demoting OFF Overdue and every other client-settable value stays
 * legal, and the READ/filter vocabulary keeps the full union.
 */
describe("invoiceStatus write boundary — Overdue is system-owned (Phase C)", () => {
  it("PUT (loadUpdateSchema) rejects financials.invoiceStatus 'Overdue' → 400 path", () => {
    expect(
      loadUpdateSchema.safeParse({ id: "l1", financials: { invoiceStatus: "Overdue" } }).success
    ).toBe(false);
  });
  it("POST (loadCreateSchema) rejects 'Overdue' at BOTH spellings (top-level + financials)", () => {
    expect(loadCreateSchema.safeParse({ invoiceStatus: "Overdue" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ financials: { invoiceStatus: "Overdue" } }).success).toBe(false);
  });
  it("manual demotion stays legal: PUT 'Sent' (and every client-settable value) passes", () => {
    // A currently-Overdue row being hand-set to Sent/Paid is the legal demotion
    // path (the cron re-promotes next run if genuinely past due) — the schema
    // must keep accepting these.
    for (const s of CLIENT_SETTABLE_INVOICE_STATUSES) {
      expect(
        loadUpdateSchema.safeParse({ id: "l1", financials: { invoiceStatus: s } }).success
      ).toBe(true);
    }
  });
  it("drift pin: CLIENT_SETTABLE_INVOICE_STATUSES === INVOICE_STATUSES minus 'Overdue'", () => {
    expect([...CLIENT_SETTABLE_INVOICE_STATUSES]).toEqual(
      INVOICE_STATUSES.filter((s) => s !== "Overdue")
    );
  });
  it("read/filter vocabulary keeps the full union (filtering BY Overdue stays legal)", () => {
    expect(INVOICE_STATUSES).toContain("Overdue");
  });
});

describe("parseDocumentKind — fail-safe document-kind parse (attach control)", () => {
  it("a valid 'ratecon' passes through (the ONLY comparand kind)", () => {
    expect(parseDocumentKind("ratecon")).toBe("ratecon");
  });
  it("a valid 'evidence' passes through", () => {
    expect(parseDocumentKind("evidence")).toBe("evidence");
  });
  it("ABSENT (null/undefined) → 'evidence' (fail-safe default, never a comparand)", () => {
    expect(parseDocumentKind(null)).toBe("evidence");
    expect(parseDocumentKind(undefined)).toBe("evidence");
  });
  it("GARBAGE / wrong-type / unknown string → 'evidence' (fail-safe, no throw, no 400)", () => {
    expect(parseDocumentKind("")).toBe("evidence");
    expect(parseDocumentKind("RATECON")).toBe("evidence"); // case-sensitive: only exact "ratecon"
    expect(parseDocumentKind("pod")).toBe("evidence");
    expect(parseDocumentKind(42)).toBe("evidence");
    expect(parseDocumentKind({})).toBe("evidence");
    expect(parseDocumentKind(["ratecon"])).toBe("evidence");
  });
  it("every DOCUMENT_KINDS value round-trips through parseDocumentKind", () => {
    for (const k of DOCUMENT_KINDS) expect(parseDocumentKind(k)).toBe(k);
  });
});

// Migration backfill logic (20260711050000_document_kind) at the PURE level: the SQL
// maps existing rows' `source` → `kind`. Pin that mapping as a function so a drift in
// the intended rule is caught by a unit test even though the SQL itself runs in the DB.
//   telegram / web-upload  → 'ratecon' (ratecon->create-load surfaces, by construction)
//   email / manual-attach / anything else → 'evidence' (remittances/correspondence/
//                                            pre-UI attaches — the fail-safe non-comparand)
function backfillKindForSource(source: string): "ratecon" | "evidence" {
  return source === "telegram" || source === "web-upload" ? "ratecon" : "evidence";
}

describe("document_kind migration backfill — source→kind mapping (pure mirror of the SQL)", () => {
  it("telegram + web-upload backfill to 'ratecon' (ingest surfaces are ratecons by construction)", () => {
    expect(backfillKindForSource("telegram")).toBe("ratecon");
    expect(backfillKindForSource("web-upload")).toBe("ratecon");
  });
  it("email stays 'evidence' (attachments are remittances/correspondence, not the rate)", () => {
    expect(backfillKindForSource("email")).toBe("evidence");
  });
  it("manual-attach stays 'evidence' (pre-UI attaches have no declared kind → fail-safe)", () => {
    expect(backfillKindForSource("manual-attach")).toBe("evidence");
  });
  it("an unknown/future source stays 'evidence' (fail-safe — never a false comparand)", () => {
    expect(backfillKindForSource("some-future-source")).toBe("evidence");
  });
});
