/**
 * Input validation at the trust boundary. Every value that enters from outside
 * — an API request body, an AI-extracted document, a parsed intent — passes
 * through a zod schema here BEFORE it reaches Prisma. The app previously spread
 * untrusted JSON straight into the database (the loads POST) and coerced
 * numbers with `parseFloat(x) || 0`, which silently turned garbage into 0.
 *
 * Two helpers:
 *  - parseOr400(schema, data): returns the parsed value, or a 400 NextResponse
 *    with the validation issues (use in API routes).
 *  - parseLoose(schema, data): returns parsed value or null (use for AI outputs
 *    where a soft failure should fall through to existing best-effort handling).
 */
import { z } from "zod";
import { NextResponse } from "next/server";
import {
  INSPECTION_PHASES, INSPECTION_CONDITIONS,
  DAMAGE_CODE_LIST, FRAME_VIEW_LIST,
  type DamageCode,
} from "./inspection-shared";
import { INVOICE_STATUSES, CLIENT_SETTABLE_INVOICE_STATUSES } from "./invoice-status";
import { INVOICE_DOC_CODES } from "./invoice-gate";
import { LOAD_DELAY_REASON_MAX } from "./load-delay-shared";
import { AUTOMATION_KEYS } from "./automation-prefs-shared";
import { MAX_ORDER_VEHICLES } from "./p6/vehicle-contract";
import { vehicleCountInput, vehicleDetailInputSchema, vehicleDetailCollectionSchema, vehicleFormCollectionSchema } from "./p6/validation";
import { LOAD_SCHEDULE_ERROR, validLoadSchedule } from "./load-schedule";
import { dateStringOrEmpty } from "./validation-drivers";
import { normalizeDollarInput } from "./money";
import { tripLocationReceiptSchema } from "./trips/location-search-contract";
export { dateStringOrEmpty, driverCreateSchema, driverUpdateSchema } from "./validation-drivers";
export { vehicleCollectionUpdateSchema, vehicleDetailInputSchema, orderSplitSchema } from "./p6/validation";
export {
  complianceExpiringQuerySchema,
  complianceExportQuerySchema,
  inspectionsIndexQuerySchema,
  complianceDocCreateSchema,
  complianceVersionCreateSchema,
  complianceDocArchiveSchema,
  complianceDocsQuerySchema,
} from "./compliance-validation";
export {
  settlementCreateSchema,
  settlementUpdateSchema,
  settlementProposalLineUpdateSchema,
  settlementRecurringWaiveSchema,
  settlementPolicySettingsSchema,
} from "./settlement-validation";
// Phase S deduction schemas, split into ./validation-deductions for the LOC
// ratchet (this file is pinned at its own count) and re-exported so every
// `from "@/lib/validation"` call site is unchanged.
export {
  deductionPlanCreateSchema,
  deductionPlanUpdateSchema,
  recurringDeductionCreateSchema,
  recurringDeductionUpdateSchema,
} from "./validation-deductions";
export {
  agentActionDecideSchema,
  arAgentConfigSchema,
  bulkDismissSchema,
  expenseSummaryQuerySchema,
  reconActionDecideSchema,
  reconEvidenceIntakeSchema,
  reconNoiseSenderSchema,
  verifyActionDecideSchema,
} from "./validation-agent";
// Canonical status/type value sets — these MIRROR the DB CHECK constraints added
// in migration 20260630020000_status_check_constraints. The DB is the hard floor
// (it rejects a bad value even from the bot/SQL); these zod enums reject the same
// bad value at the API edge with a clean 400 instead of a DB 500. Keep both lists
// in lockstep with the migration. paymentTerms is deliberately NOT enumerated
// (free-form parsed rate-con text).
export const LOAD_STATUSES = ["Pending", "InTransit", "Delivered", "Cancelled"] as const;

// Document.kind vocabulary — what a file IS (mirrors the Document.kind String union
// in schema.prisma + DocumentKind in documents.ts). "ratecon" is the ONLY verify
// comparand (checks.ts); "evidence" (POD/BOL/lumper/remittance) never is.
export const DOCUMENT_KINDS = ["ratecon", "evidence"] as const;
export type DocumentKindValue = (typeof DOCUMENT_KINDS)[number];

/** FAIL-SAFE parse of a client-supplied document kind (the drawer's attach control):
 *  a valid "ratecon"/"evidence" passes through; ANY other value — absent, blank,
 *  garbage, wrong type — degrades to "evidence" (the safe non-comparand default),
 *  never a 400. Rationale (locked): mis-declaring a ratecon as evidence merely omits
 *  a card; mis-declaring evidence as a ratecon fires a FALSE gross/VIN/route card —
 *  so an ambiguous kind must land as evidence (under-flag discipline). Mirrors the
 *  DB column DEFAULT 'evidence'. */
export function parseDocumentKind(value: unknown): DocumentKindValue {
  return value === "ratecon" ? "ratecon" : "evidence";
}
// INVOICE_STATUSES is defined in the zero-server-import invoice-status.ts (so the
// "use client" UI can import ONE canonical array without dragging this module's
// server deps into the browser bundle) and re-exported here so the routes that
// already pull status vocab from validation.ts (reports/run) keep working
// unchanged. NOTE the split (Phase C, C-2): the full union is READ/filter vocab
// only; the load WRITE schemas below enum CLIENT_SETTABLE_INVOICE_STATUSES
// (minus "Overdue" — cron-owned, see invoice-status.ts).
export { INVOICE_STATUSES };

// Org member roles — the single list, mirroring the `Role` union in
// require-role.ts. Was hand-copied into /api/invitations and /api/members; now
// both routes AND the client invite form validate against this one enum, so a
// role added here can't drift out of sync across the three call sites.
export const ORG_ROLES = ["owner", "admin", "dispatcher", "accountant", "driver", "readonly"] as const;

/**
 * A money field that may arrive as a dollar number or a "$1,250.50" string.
 * Non-negative: a negative gross or driver pay is corrupt input, rejected at the
 * boundary so it never reaches toCents()/settle(). Strings are normalized
 * ($ and , stripped) before the numeric check.
 */
const dollarish = z
  .union([z.number(), z.string()])
  .optional()
  .nullable()
  .refine(
    (v) => {
      if (v === undefined || v === null || v === "") return true;
      return normalizeDollarInput(v) !== null;
    },
    { message: "must be a non-negative dollar amount" }
  );

/** Phase 7 #4 — org profile / branding (PATCH /api/org). All fields optional
 *  (partial update); name can't be blanked (an org must keep a name). The
 *  branding fields feed the invoice PDF header. Empty strings are normalized to
 *  null at the route so a cleared field stores NULL, not "".
 *
 *  logoKey is DELIBERATELY NOT here: it's a storage pointer, and accepting a
 *  client-named key is a cross-tenant IDOR (a caller could store another org's
 *  key and read its object via GET /api/org/logo). The logo-upload route mints
 *  and persists the key itself (server-side, org-scoped); clearing the logo is
 *  the separate `removeLogo` flag below, never a client-supplied key. */
export const orgUpdateSchema = z.object({
  name: z.string().trim().min(1, "Company name is required").max(200).optional(),
  usDot: z.string().max(40).optional().nullable(),
  mcNumber: z.string().max(40).optional().nullable(),
  address: z.string().max(300).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  remitTo: z.string().max(1000).optional().nullable(),
  // Explicit "clear the logo" action — a boolean, not a key. True → set logoKey
  // NULL. The only way a client can affect logoKey via PATCH, and it can only
  // clear, never point.
  removeLogo: z.boolean().optional(),
});

/** Customer/broker create + update (POST/PATCH /api/customers). */
export const customerCreateSchema = z.object({
  name: z.string().min(1, "name is required").max(300),
  contactName: z.string().max(200).optional().nullable(),
  email: z.string().email().optional().nullable().or(z.literal("")),
  phone: z.string().max(40).optional().nullable(),
  mcNumber: z.string().max(40).optional().nullable(),
  paymentTerms: z.string().max(60).optional().nullable(),
  // P0-2: factoring/QuickPay fee percentage (0–100), NOT money — mirrors
  // driverCreateSchema.marginPercent's .min(0).max(100). Coerced so a form string
  // ("6") parses; nullable so "no factoring" clears it. Rejects (400) out-of-range
  // rather than clamping, same posture as marginPercent.
  quickPayFeePercent: z.coerce.number().min(0).max(100).optional().nullable(),
  // ACC-10 is already integer CENTS on this API boundary. Do not coerce strings:
  // "", "abc", and formatted dollars must be loud 400s, never a silent $0.
  creditLimitCents: z.number().int().min(0).max(2_147_483_647).optional().nullable(),
  requiredInvoiceDocs: z.array(z.enum(INVOICE_DOC_CODES)).max(INVOICE_DOC_CODES.length).optional(),
  status: z.enum(["Active", "Blocked"]).optional(),
  blocklistNote: z.string().max(500).optional().nullable(),
  // Contact Book extras (P-CONTACTS). emails/phones are the ADDITIONAL ones beyond
  // the primary email/phone; each entry bounded + the array capped so a paste can't
  // balloon the row. Empty strings are dropped at the route.
  emails: z.array(z.string().email().or(z.literal(""))).max(10).optional(),
  phones: z.array(z.string().max(40)).max(10).optional(),
  address: z.string().max(300).optional().nullable(),
  zip: z.string().max(20).optional().nullable(),
  usDot: z.string().max(40).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
});

export const customerUpdateSchema = customerCreateSchema.partial().extend({
  id: z.string().min(1, "id is required"),
});

/** Invite a team member (POST /api/invitations). Shared with the client invite
 *  form so the email/role rules match on both sides — the form shows the field
 *  error inline, the route re-validates as the real gate. */
export const inviteSchema = z.object({
  email: z.string().email().max(200),
  role: z.enum(ORG_ROLES).optional(),
  driverId: z.string().min(1).max(200).optional().nullable(),
  delivery: z.enum(["email", "link"]).default("email"),
}).superRefine((value, ctx) => {
  if (value.role === "driver" && !value.driverId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["driverId"],
      message: "Select the driver this account belongs to",
    });
  }
  if (value.role !== "driver" && value.driverId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["driverId"],
      message: "Only driver memberships can link a driver",
    });
  }
});

export const loadFormSchema = z.object({
  // The only two the old form marked required (origin/destination) plus the
  // money fields; everything else optional to match the permissive create path.
  customerName: z.string().max(300).optional().default(""),
  loadNumber: z.string().max(120).optional().default(""),
  // Vehicle identity lives only in `vehicles`. The old hidden vehicleInfo/vin
  // aliases duplicated row 1 and could remain invalid after the operator fixed
  // the visible row, permanently blocking submit with a misleading VIN error.
  vehicles: vehicleFormCollectionSchema,
  vehicleRemovalReason: z.string().trim().max(500).optional().default(""),
  sourceReviewReason: z.string().trim().max(1000).optional().default(""),
  origin: z.string().min(1, "Origin is required").max(300),
  destination: z.string().min(1, "Destination is required").max(300),
  originAddress: z.string().max(300).optional().default(""),
  destinationAddress: z.string().max(300).optional().default(""),
  // Required (lost-load fix, #31579-66768): a blank pickup date used to save
  // successfully and then be invisible on the Week Board's default view, which
  // hard-filters loads with no pickupDate. The form now blocks the submit with a
  // clear message instead of letting a dateless load slip through — this also
  // catches an OCR-reviewed load whose parsed pickup date came back empty/garbled.
  pickupDate: z.string().min(1, "Pickup date is required").max(40),
  deliveryDate: z.string().max(40).optional().default(""),
  promisedDeliveryDate: z.string().max(40).optional().default(""),
  distanceMiles: z.string().max(20).optional().default(""),
  driverId: z.string().max(60).optional().default(""),
  // Money as display strings. dollarish-style refine: non-empty must be a
  // non-negative dollar amount. Required (the old form marked both required).
  grossRate: z.string().min(1, "Gross rate is required").refine(
    (v) => normalizeDollarInput(v) !== null,
    { message: "Must be a non-negative dollar amount" }
  ),
  driverPay: z.string().min(1, "Driver pay is required").refine(
    (v) => normalizeDollarInput(v) !== null,
    { message: "Must be a non-negative dollar amount" }
  ),
  paymentTerms: z.string().max(120).optional().default(""),
  paymentMethod: z.union([z.enum(["BILL", "COP", "COD"]), z.literal("")]).refine(
    (v): v is "BILL" | "COP" | "COD" => v === "BILL" || v === "COP" || v === "COD",
    { message: "Select Bill, COP, or COD" }
  ),
  collectionAmount: z.string().optional().default(""),
  collectionPayer: z.string().trim().max(300).optional().default(""),
  collectionInstrument: z.enum(["", "cash", "cashiers_check", "check", "other"]).optional().default(""),
  carrierMC: z.string().max(40).optional().default(""),
  specialInstructions: z.string().max(2000).optional().default(""),
}).refine((v) => validLoadSchedule(v.pickupDate, v.deliveryDate), { message: LOAD_SCHEDULE_ERROR, path: ["deliveryDate"] }).refine(
  // Same cross-field guard the wire's financialsInput enforces: driver pay can
  // never exceed gross (would book negative company profit). Shown inline on
  // driverPay before the request is ever sent.
  (f) => {
    const gross = normalizeDollarInput(f.grossRate);
    const pay = normalizeDollarInput(f.driverPay);
    const g = gross == null || gross === "" ? Number.NaN : Number(gross);
    const d = pay == null || pay === "" ? Number.NaN : Number(pay);
    return !Number.isFinite(g) || !Number.isFinite(d) || d <= g;
  },
  { message: "Driver pay cannot exceed the gross rate", path: ["driverPay"] }
).refine((v) => v.collectionAmount === "" || normalizeDollarInput(v.collectionAmount) !== null, { message: "Enter a non-negative amount.", path: ["collectionAmount"] }).refine((v) => v.paymentMethod !== "COP" || v.collectionAmount !== "", { message: "Enter the amount to collect at pickup.", path: ["collectionAmount"] });

// Two views of the same schema. LoadFormInput is what react-hook-form holds in
// its fields and what `reset()`/`defaultValues` accept — the PRE-coercion shape
// (vehicleCount may arrive as a string from a numeric <input>, optionals may be
// omitted). LoadFormValues is the POST-parse shape the submit handler receives
// (vehicleCount is a number, defaults applied). useForm is typed on the input so
// zodResolver's own input type lines up; the resolved output flows to onSubmit.
export type LoadFormInput = z.input<typeof loadFormSchema>;
export type LoadFormValues = z.output<typeof loadFormSchema>;

/** Coerce a dollarish value to a plain number for cross-field comparison. */
function toNum(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const normalized = normalizeDollarInput(v);
  if (normalized == null || normalized === "") return null;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** Financials sub-object on a load write (dollars in, converted server-side).
 *  invoiceStatus enums the CLIENT-SETTABLE set (no "Overdue" — cron-owned, C-2):
 *  a request writing "Overdue" 400s here; demoting off Overdue stays legal. */
const financialsInput = z
  .object({
    grossRate: dollarish,
    driverPay: dollarish,
    // Amount RECEIVED in wire dollars; the route converts it via money.ts. `dollarish`
    // gives it the SAME contract: a dollar number or "$1,850.50" string, absent/
    // null legal, non-negative enforced. Required by the route ONLY on a becoming-
    // Paid transition (C-2 server gate); a stored 0 vs NULL distinction lives in the
    // DB (NULL = unknown, never 0). Overpay is legal here (no <= grossRate refine —
    // a broker CAN pay more than the invoice; only driverPay is capped at gross).
    paidAmountCents: dollarish,
    paymentReference: z.string().trim().max(120).optional().nullable(),
    paymentVoidReason: z.string().trim().min(1).max(1000).optional(),
    invoiceStatus: z.enum(CLIENT_SETTABLE_INVOICE_STATUSES).optional().nullable(),
    dueDate: z.string().datetime().optional().nullable().or(z.string().optional().nullable()),
  })
  // Driver pay can never exceed gross — that would book a negative company
  // profit. Reject at the boundary (matches settleManual's guard).
  .refine(
    (f) => {
      const g = toNum(f.grossRate);
      const d = toNum(f.driverPay);
      return g === null || d === null || d <= g;
    },
    { message: "driverPay cannot exceed grossRate", path: ["driverPay"] }
  )
  .optional()
  .nullable();

/** Load create (POST /api/loads). Permissive on optional text fields, strict on
 *  the few that drive money + identity. Unknown keys are dropped, not spread. */
const loadWriteSchema = z.object({
  customerName: z.string().max(300).optional().nullable(),
  // Loose OCR email; resolveCustomerId validates and drops garbage fail-soft.
  brokerEmail: z.string().max(200).optional().nullable(),
  origin: z.string().max(300).optional().nullable(),
  destination: z.string().max(300).optional().nullable(),
  /** Opaque server receipts; raw coordinate fields are intentionally absent. */
  tripLocationReceipts: z.object({
    pickup: tripLocationReceiptSchema,
    delivery: tripLocationReceiptSchema,
  }).strict().optional(),
  loadId: z.string().max(120).optional().nullable(),
  loadNumber: z.string().max(120).optional().nullable(),
  status: z.enum(LOAD_STATUSES).optional().nullable(),
  paymentTerms: z.string().max(120).optional().nullable(),
  driverId: z.string().max(60).optional().nullable(),
  // Equipment is owned by Driver. Keep explicit forbidden keys instead of
  // relying on z.object's unknown-key stripping: a stale or direct client must
  // get a loud 400, never a misleading 200 that silently ignores its choice.
  truckId: z.never({ error: "Assign truck on the driver profile" }).optional(),
  trailerId: z.never({ error: "Assign trailer on the driver profile" }).optional(),
  driverAssigned: z.string().max(200).optional().nullable(),
  carrierName: z.string().max(200).optional().nullable(),
  vehicleInfo: z.string().max(300).optional().nullable(),
  vin: z.string().max(40).optional().nullable(),
  schemaVersion: z.literal(2).optional(),
  declaredVehicleCount: vehicleCountInput,
  vehicles: vehicleDetailCollectionSchema.optional(),
  sourceReviewReason: z.string().trim().min(3).max(1000).optional(),
  vehicleRemovalReason: z.string().trim().min(3).max(500).optional().nullable(),
  sourceDocumentKey: z.string().max(500).optional().nullable(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/, "contentHash must be a lowercase SHA-256").optional().nullable(),
  grossRate: dollarish,
  // BILL enters AR; COD remains outside invoice/dunning. Omission keeps DB default.
  paymentMethod: z.enum(["BILL", "COP", "COD"]).optional(),
  collectionAmountCents: z.number().int().nonnegative().max(2_147_483_647).nullable().optional(),
  collectionPayer: z.string().trim().max(300).nullable().optional(),
  collectionInstrument: z.enum(["cash", "cashiers_check", "check", "other"]).nullable().optional(),
  // Client-settable set only (no "Overdue" — cron-owned, C-2; see invoice-status.ts).
  invoiceStatus: z.enum(CLIENT_SETTABLE_INVOICE_STATUSES).optional().nullable(),
  // P-DASH.0: committed delivery date (On-Time %) + manual/OCR mileage (RPM).
  // promisedDeliveryDate arrives as a YYYY-MM-DD string; distanceMiles as a
  // number or numeric string from the form. Both nullable — coerced at the route.
  promisedDeliveryDate: z.string().max(40).optional().nullable(),
  // P-DASH.0 hardening: the ACTUAL pickup/delivery dates off the rate-con. The OCR
  // extracts these (parsedDocumentSchema) but loadCreateSchema previously DROPPED
  // them, so a freshly-ingested load lost its real schedule (deliveryDate was only
  // stamped later at mark-Delivered; pickupDate only via a bot assign). Load Cycle
  // Time (deliveryDate − pickupDate, P-DASH.3) needs both. YYYY-MM-DD strings,
  // coerced to Date at the route (same Invalid-Date guard as promisedDeliveryDate).
  // pickupDate uses dateStringOrEmpty (lost-load fix, #31579-66768): a PROVIDED but
  // unparseable value now 400s instead of silently dropping — the route used to
  // save the load with no pickupDate at all, making it invisible on the Week
  // Board's default view. Absent/null stays legal (bot + OCR paths create loads
  // with no date yet).
  pickupDate: dateStringOrEmpty,
  deliveryDate: dateStringOrEmpty,
  // "" AND 0 must mean UNSET (null) — a 0-mile load would pollute RPM (scoped to
  // loads WITH miles → a stored 0 reads as $X/0mi). This matches the bot's
  // parseMilesOrNull (n > 0 ? n : null) so web and bot agree on what 0 means.
  // .max bounds it under Postgres INT4 so an over-range value is a clean 400 at
  // the boundary, not a generic 500 from the DB (no real lane is >20k miles).
  distanceMiles: z.preprocess(
    (v) => (v === "" || v === null || v === undefined || Number(v) === 0 ? null : v),
    z.coerce.number().int().positive().max(20_000).nullable()
  ).optional(),
  // Provenance for an incoming distanceMiles. "manual" marks a human-typed
  // number; anything else (including absent) is treated as rate-con "stated".
  // "calculated" is NOT accepted from the wire — only the server's own lane
  // lookup may claim that, so a client can't pass an estimate off as a contract
  // number. See prisma/schema.prisma Load.milesSource.
  milesSource: z.enum(["stated", "manual"]).optional(),
  // Ingestion-completeness sweep: the OCR extracts these and the columns all
  // exist on Load, but loadCreateSchema previously DROPPED them — so a web load
  // (and the request body) lost the carrier MC, pickup/drop street addresses, and
  // rate-con notes. Plain optional text; no migration (columns pre-exist).
  carrierMC: z.string().max(40).optional().nullable(),
  originAddress: z.string().max(300).optional().nullable(),
  destinationAddress: z.string().max(300).optional().nullable(),
  specialInstructions: z.string().max(2000).optional().nullable(),
  additionalNotes: z.string().max(2000).optional().nullable(),
  // Cars on this load — drives cars/load + $/car (cockpit). Column exists with a
  // DB default of 1; a blank field means "use the default", so "" → 1 (not null
  // or 0). Bounded (1..12: a 9-car rig is the realistic max; 12 leaves headroom)
  // so an over-range value is a clean 400, not a DB error.
  vehicleCount: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? 1 : v),
    z.coerce.number().int().min(1).max(12)
  ).optional(),
  financials: financialsInput,
});

export const loadCreateSchema = loadWriteSchema.refine(
  (v) => v.paymentMethod !== "COP" || v.collectionAmountCents != null,
  { message: "Enter the amount to collect at pickup.", path: ["collectionAmountCents"] },
).refine((v) => validLoadSchedule(v.pickupDate, v.deliveryDate), { message: LOAD_SCHEDULE_ERROR, path: ["deliveryDate"] });

const boardPositionItem = z.object({ id: z.string().min(1), position: z.number().int().positive() });
const boardPositionsSchema = z.array(boardPositionItem).max(100)
  .refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length, "load ids must be unique");
const boardStateItem = z.object({
  id: z.string().min(1),
  position: z.number().int().positive().nullable(),
  driverId: z.string().min(1).nullable(),
  pickupDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
const boardStateSchema = z.array(boardStateItem).max(100)
  .refine((rows) => new Set(rows.map(({ id }) => id)).size === rows.length, "load ids must be unique");

export const loadUpdateSchema = loadWriteSchema
  .omit({
    sourceDocumentKey: true,
    contentHash: true,
    schemaVersion: true,
    declaredVehicleCount: true,
    vehicles: true,
    tripLocationReceipts: true,
    // Create-only compatibility/input aliases. None is a Load column, and the
    // PUT route spreads validated fields into Prisma; accepting one would turn a
    // client mistake into an unknown-argument 500.
    loadId: true,
    grossRate: true,
    invoiceStatus: true,
    vehicleRemovalReason: true,
    sourceReviewReason: true,
  })
  .partial()
  .extend({
    id: z.string().min(1, "id is required"),
    boardPositions: boardPositionsSchema.optional(),
    expectedBoardState: boardStateSchema.optional(),
  })
  // A PUT is a partial patch over a fixed field allowlist. Stripping unknown
  // fields would answer 200 while ignoring an operator edit (or conceal a stale
  // client contract); reject them loudly at the API edge instead.
  .strict()
  .superRefine((value, ctx) => {
    if (value.boardPositions && !value.boardPositions.some(({ id }) => id === value.id)) {
      ctx.addIssue({ code: "custom", path: ["boardPositions"], message: "must include the moved load" });
    }
    if (value.boardPositions) {
      const positionIds = [...value.boardPositions.map(({ id }) => id)].sort();
      const expectedIds = [...(value.expectedBoardState ?? []).map(({ id }) => id)].sort();
      if (positionIds.join("|") !== expectedIds.join("|")) {
        ctx.addIssue({
          code: "custom",
          path: ["expectedBoardState"],
          message: "must exactly describe every affected load",
        });
      }
      const allowed = new Set([
        "id", "driverId", "pickupDate", "boardPositions", "expectedBoardState",
      ]);
      if (Object.entries(value).some(([key, entry]) => entry !== undefined && !allowed.has(key))) {
        ctx.addIssue({
          code: "custom",
          path: ["boardPositions"],
          message: "board moves cannot be combined with other load edits",
        });
      }
    } else if (value.expectedBoardState) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedBoardState"],
        message: "requires boardPositions",
      });
    }
  });
/** P2-4 — manually retry a dead-lettered QBO push (POST /api/qbo/retry). entity
 *  picks the push target (invoice = Financials, bill = Settlement); id is the row.
 *  Ownership/existence is enforced server-side (updateMany WHERE {id, orgId}); the
 *  enum rejects any other entity string at the boundary with a clean 400. */
export const qboRetrySchema = z.object({
  entity: z.enum(["invoice", "bill"]),
  id: z.string().min(1, "id is required"),
});

/** Settings write (POST /api/settings). */
export const settingSchema = z.object({
  key: z.string().min(1).max(120),
  value: z.string(),
  // isSecret is intentionally NOT part of this contract: the server DERIVES it
  // (route.ts: !PUBLIC_CONFIG_KEYS.has(key)) so a client can't flip a secret to
  // non-secret and read it back (audit finding #3, b). Any client-sent isSecret
  // is a harmless ignored extra.
});

/** Delivery-prefs write (PATCH /api/delivery-prefs) — one toggle per call.
 *  `"dunning"` was removed from this enum 2026-08-04 (§23 Decision 3, lever 2):
 *  a PATCH naming it now 400s at the schema, so the deleted legacy send loop's
 *  AppConfig key can no longer even be written from the web surface. */
export const deliveryPrefUpdateSchema = z.object({
  key: z.enum(["digest", "invoiceEmail", "statementEmail"]),
  enabled: z.boolean(),
});

export const loadboardRosterUpdateSchema = z.object({
  driverIds: z.array(z.string().min(1)).max(250).refine((ids) => new Set(ids).size === ids.length, "driverIds must be unique"),
});

/** eBOL v1 (Phase 1b) — load-inspection schemas. Value sets come from
 *  inspection-shared.ts (zero-server-import, so this file stays client-safe).
 *
 *  fileKey / signature keys are DELIBERATELY NOT here (audit #1), same reason
 *  logoKey is omitted from orgUpdateSchema above: a storage pointer is never
 *  client-writable — row-scope ≠ pointer-scope, and accepting one is a
 *  cross-tenant file-read IDOR the moment a serve route presigns it. The
 *  photo/signature upload routes mint keys server-side (org-namespaced) and
 *  write the rows themselves; keys never round-trip through the client. */

/** Mint/rotate a capture link (POST /api/loads/inspections). */
export const inspectionLinkCreateSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
  vehicleId: z.string().min(1).max(100).optional(),
  phase: z.enum(INSPECTION_PHASES),
});

/** Public partial save (POST /api/inspect/save) — ALL fields optional, each
 *  bounded. conditions travels as an ARRAY of validated tokens (the server
 *  stores the CSV via arrayToConditions). partyName/partyPhone map to
 *  consignor* at pickup and consignee* at delivery; keys/remotes/headrests are
 *  delivery-only counters. Pre-sign only — the phase-signed guard is enforced
 *  server-side in applyInspectionSave (C-2), not here. */
export const inspectionSaveSchema = z.object({
  odometer: z.number().int().min(0).max(2_000_000).optional().nullable(),
  conditions: z.array(z.enum(INSPECTION_CONDITIONS)).max(INSPECTION_CONDITIONS.length).optional(),
  comments: z.string().max(2000).optional().nullable(),
  exception: z.string().max(2000).optional().nullable(),
  partyName: z.string().max(120).optional().nullable(),
  partyPhone: z.string().max(40).optional().nullable(),
  keysCount: z.number().int().min(0).max(99).optional().nullable(),
  remotesCount: z.number().int().min(0).max(99).optional().nullable(),
  headrestsCount: z.number().int().min(0).max(99).optional().nullable(),
});

/** Add a structured damage entry (POST /api/inspect/damage). view/x/y are the
 *  S4 car-frame marker placement — all optional, but ALL-THREE-OR-NONE: a
 *  marker without a view (or a view without coordinates) is meaningless, so a
 *  partial trio is rejected at the boundary rather than silently stored as a
 *  view-only or coordinate-only row (the same "reject the incoherent shape"
 *  posture as financialsInput's driverPay<=grossRate refine above). x/y are
 *  normalized 0..1 within that view's SVG viewBox (vehicle-frames.tsx). */
export const clientMutationIdSchema = z
  .string()
  .min(8)
  .max(120)
  .regex(/^[A-Za-z0-9._:-]+$/, "clientMutationId contains unsupported characters");

export const inspectionDamageCreateSchema = z
  .object({
    code: z.enum(DAMAGE_CODE_LIST as [DamageCode, ...DamageCode[]]),
    area: z.string().max(120).optional().nullable(),
    note: z.string().max(500).optional().nullable(),
    view: z.enum(FRAME_VIEW_LIST).optional().nullable(),
    x: z.number().min(0).max(1).optional().nullable(),
    y: z.number().min(0).max(1).optional().nullable(),
    /** The context photo this mark was placed on (condition capture §7). A
     *  SERVER-minted InspectionPhoto id — re-scoped to the token's own
     *  inspection and phase before it is persisted, never trusted as a pointer
     *  just because the row it lands on is in scope. Undeclared keys are
     *  STRIPPED by zod, so a field the fix depends on has to be declared here
     *  or it silently never arrives. */
    anchorPhotoId: z.string().min(1).max(64).optional().nullable(),
    clientMutationId: clientMutationIdSchema.optional(),
  })
  .refine(
    (v) => {
      const present = [v.view, v.x, v.y].filter((f) => f !== undefined && f !== null).length;
      return present === 0 || present === 3;
    },
    { message: "view, x, and y must all be provided together, or all omitted", path: ["view"] }
  );

/** Void an inspection (org-side admin PATCH). voidReason is REQUIRED — a void
 *  is a terminal audit event, mirroring the settlement void norm. */
export const inspectionVoidSchema = z.object({
  id: z.string().min(1, "id is required"),
  voidReason: z.string().min(1, "voidReason is required").max(500),
});
/** Driver TMA (S2) — /api/tma/* request bodies. The routes re-run these behind
 *  requireTma (the initData gate); the client mirrors them for inline UX. loadId
 *  is always the driver-owned load the action targets (ownership is verified
 *  server-side, never trusted from the body). */
/** POST /api/tma/inspections {loadId, phase} — mint/rotate a capture token for
 *  the driver's own load. phase reuses the eBOL enum. */
export const tmaInspectionCreateSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
  vehicleId: z.preprocess(
    (raw) => (typeof raw === "string" && raw.trim().length === 0 ? undefined : raw),
    z.string().min(1).max(100).optional()
  ),
  phase: z.enum(INSPECTION_PHASES),
});
/** POST /api/tma/deliver {loadId} — mark the driver's own InTransit load Delivered. */
/** POST /api/tma/deliver {loadId, lat?, lng?, accuracy?} — the driver marks
 *  their own InTransit load Delivered. Coordinates are OPTIONAL geo-stamping:
 *  LocationManager is version-gated and permission-gated, so delivery must
 *  always succeed without them. Bounded to valid WGS-84 for the same reason as
 *  check-in — garbage is a clean 400 at the edge, never a stored bogus stamp.
 *  Float is correct here (GPS is not money). */
export const tmaDeliverSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
  lat: z.number().min(-90).max(90).optional().nullable(),
  lng: z.number().min(-180).max(180).optional().nullable(),
  accuracy: z.number().min(0).max(10_000).optional().nullable(),
});
export const tmaStartSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
});
export const loadDelaySchema = z.object({ loadId: z.string().min(1), reason: z.string().trim().min(1).max(LOAD_DELAY_REASON_MAX).nullable() });
/** POST /api/tma/checkin {loadId, lat, lng, accuracy?} — a GPS breadcrumb on the
 *  driver's own load. Coordinates are BOUNDED to valid WGS-84 ranges (a garbage
 *  value is a clean 400 at the edge, never a stored bogus stamp); accuracy is an
 *  optional non-negative meters value, capped so a device error can't store a
 *  nonsensical radius. Float (GPS is not money — Float is correct here). */
export const tmaCheckinSchema = z.object({
  loadId: z.string().min(1, "loadId is required"),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(10_000).optional().nullable(),
});
export const phoneCheckinSchema = z.object({ loadId: z.string().min(1), note: z.string().trim().max(500).optional().nullable() });
export const statementActionSchema = z.object({ id: z.string().min(1, "id is required"), requestId: z.string().uuid(), channel: z.enum(["email", "telegram"]).default("email") }).strict();
export const statementWeeklyQuerySchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).refine((value) => value.from <= value.to);
export const automationPrefUpdateSchema = z.object({ key: z.enum(AUTOMATION_KEYS), enabled: z.boolean() }).strict();
/** AI-extracted document — the output of parseDocument before it hits Prisma. */
export const parsedDocumentSchema = z.object({
  schemaVersion: z.literal(2).optional(),
  loadNumber: z.string().optional().nullable(),
  customerName: z.string().optional().nullable(),
  // Broker/shipper email off the rate-con (Phase 1a delivery gap). Loose string
  // like its OCR siblings — real email-format validation happens downstream at
  // resolveCustomerId, so a mangled OCR read here is dropped there, never blocks
  // the whole document parse (an .email() refine here would fail the ENTIRE
  // passthrough object via parseLoose on garbage, discarding a good load parse
  // over one bad field).
  brokerEmail: z.string().optional().nullable(),
  // Parser-only route provenance. These fields let the semantic normalizer
  // distinguish a physical pickup/delivery stop from a syntactically valid
  // broker or carrier header address. Keep them loose here for the same reason
  // as brokerEmail: an unfamiliar model token must review-gate only the route,
  // not discard every other valid fact in the extraction.
  brokerAddress: z.string().optional().nullable(),
  originSourceRole: z.string().optional().nullable(),
  destinationSourceRole: z.string().optional().nullable(),
  origin: z.string().optional().nullable(),
  originAddress: z.string().optional().nullable(),
  destination: z.string().optional().nullable(),
  destinationAddress: z.string().optional().nullable(),
  vehicleInfo: z.string().optional().nullable(),
  vin: z.string().optional().nullable(),
  declaredVehicleCount: vehicleCountInput,
  vehicles: z.array(vehicleDetailInputSchema).max(MAX_ORDER_VEHICLES).optional().nullable(),
  // Ingestion sweep: number of cars on the load (cars/load + $/car cockpit
  // metrics). Number or numeric string from OCR; defaulted to 1 at persistence.
  vehicleCount: vehicleCountInput,
  // Keep malformed model strings for the semantic normalizer: it nulls only
  // the bad money fact, flags review, and preserves valid route/vehicle facts.
  grossRate: z.union([z.number(), z.string()]).optional().nullable(),
  carrierRateCandidates: z.array(z.object({
    amount: z.union([z.number(), z.string()]),
    page: z.number().int().positive().optional().nullable(),
    evidence: z.string().max(240).optional().nullable(),
  })).max(24).optional().nullable(),
  missingVehicleManifest: z.boolean().optional().nullable(),
  paymentMethod: z.enum(["BILL", "COP", "COD"]).optional().nullable(),
  paymentMethodCandidates: z.array(z.enum(["BILL", "COP", "COD"])).max(3).optional().nullable(),
  driverPay: z.union([z.number(), z.string()]).optional().nullable(),
  paymentTerms: z.string().optional().nullable(),
  pickupDate: z.string().optional().nullable(),
  deliveryDate: z.string().optional().nullable(),
  // P-DASH.0: the rate-con's committed delivery date and stated mileage, when
  // present on the document. OCR-prefilled; both feed cockpit metrics (On-Time %,
  // RPM). Loose strings — coerced/parsed at the persistence boundary, not here.
  promisedDeliveryDate: z.string().optional().nullable(),
  distanceMiles: z.union([z.number(), z.string()]).optional().nullable(),
  specialInstructions: z.string().optional().nullable(),
  carrierName: z.string().optional().nullable(),
  carrierMC: z.string().optional().nullable(),
  commodity: z.string().optional().nullable(),
  // Set when the parsing pipeline cannot confidently trust a money or identity
  // field — the owner should eyeball this load.
  needsReview: z.boolean().optional(),
  // Server-owned provider receipt. The strict provider schema cannot emit this;
  // parseDocument attaches it only after domain validation. It is persisted with
  // Document.parsedData so model regressions can be traced without storing a
  // second copy of document content in logs.
  parseProvenance: z.object({
    provider: z.literal("openrouter"),
    model: z.string().min(1).max(120),
    requestIds: z.array(z.string().min(1).max(200)).max(2),
    readCount: z.number().int().min(0).max(2),
    failureReasons: z.array(z.enum([
      "unconfigured",
      "unsupported_media",
      "size_exceeded",
      "timeout",
      "provider_error",
      "invalid_response",
    ])).max(2).optional(),
  }).strict().optional(),
}).strip(); // discard arbitrary model/prompt-injected keys at the provider boundary

export type ParsedDocument = z.infer<typeof parsedDocumentSchema>;

/** Parse and return data, or a 400 NextResponse listing the issues. */
export function parseOr400<T extends z.ZodTypeAny>(
  schema: T,
  data: unknown
): z.infer<T> | NextResponse {
  const result = schema.safeParse(data);
  if (!result.success) {
    return NextResponse.json(
      { error: "Invalid input", issues: result.error.issues.map((i) => ({ path: i.path, message: i.message })) },
      { status: 400 }
    );
  }
  return result.data;
}

/** Soft parse for AI outputs: return parsed data or null (caller falls back). */
export function parseLoose<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> | null {
  const result = schema.safeParse(data);
  return result.success ? result.data : null;
}
