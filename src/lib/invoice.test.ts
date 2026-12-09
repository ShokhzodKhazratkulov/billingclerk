import { describe, it, expect, vi, beforeEach } from "vitest";
import { calculateDueDate } from "./date-utils";
import {
  BILLED_INVOICE_STATUSES,
  INVOICE_STATUSES,
  isBilled,
  isVoidableInvoiceStatus,
} from "./invoice-status";

// ── Mocks for the createInvoice ORCHESTRATION tests (below). withOrg is mocked
// to run the callback against a controllable `tx`; the post-tx side effects
// (QBO push, invoice auto-email) are spies so we can assert WHICH path fires
// them. These module mocks are hoisted file-wide but don't touch the pure
// due-date / isBilled suites above (those import from date-utils / invoice-status
// directly, not from invoice.ts). */
const sendInvoiceEmail = vi.fn();
const pushInvoiceToQbo = vi.fn();
const isQboConfigured = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/invoice-email", () => ({ sendInvoiceEmail: (...a: unknown[]) => sendInvoiceEmail(...a) }));
vi.mock("@/lib/qbo/invoice-sync", () => ({ pushInvoiceToQbo: (...a: unknown[]) => pushInvoiceToQbo(...a) }));
vi.mock("@/lib/qbo/client", () => ({ isQboConfigured: (...a: unknown[]) => isQboConfigured(...a) }));
vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

/**
 * invoice.ts's own termsDays was retired: due-date math is unified under
 * calculateDueDate (date-utils.ts), the single terms→due-date authority.
 * These tests pin the exact dialect coverage invoice creation depends on,
 * exercised the way invoice.ts calls it (UTC-midnight base). Deeper dialect
 * cases (business-day walks over holidays, bare numbers) live in
 * date-utils.test.ts.
 */
const BASE = new Date("2026-01-05T00:00:00Z"); // a Monday, no holidays nearby
const day = (d: Date) => d.toISOString().slice(0, 10);

describe("invoice due-date terms via calculateDueDate", () => {
  it("extracts the number from Net-style terms", () => {
    expect(day(calculateDueDate(BASE, "Net 15"))).toBe("2026-01-20");
    expect(day(calculateDueDate(BASE, "NET30"))).toBe("2026-02-04");
    expect(day(calculateDueDate(BASE, "45 days"))).toBe("2026-02-19");
  });
  it("treats quick-pay as 2 BUSINESS days", () => {
    expect(day(calculateDueDate(BASE, "QuickPay"))).toBe("2026-01-07");
    expect(day(calculateDueDate(BASE, "Quick Pay 2 Business Days"))).toBe("2026-01-07");
  });
  it("treats COD / due-on-receipt as due immediately", () => {
    expect(day(calculateDueDate(BASE, "COD"))).toBe("2026-01-05");
    expect(day(calculateDueDate(BASE, "Due on receipt"))).toBe("2026-01-05");
  });
  it("defaults to Net-30 for empty/unknown terms", () => {
    expect(day(calculateDueDate(BASE, ""))).toBe("2026-02-04");
    expect(day(calculateDueDate(BASE, "whenever"))).toBe("2026-02-04");
  });
});

/**
 * isBilled() (audit #8 + #16) — the SINGLE billed-predicate authority shared
 * by the invoice document route and billing-view.tsx. These pin the exact
 * prod data shape that motivated the extraction: on the reconciled prod data,
 * MANY billed loads carry a status (e.g. Paid) but a NULL invoiceNumber
 * (imported, never web-invoiced) — an invoiceNumber-only guard would 404
 * every real invoice.
 */
describe("isBilled", () => {
  it("is false for Pending + null invoiceNumber (the 404 case: guessable-URL nav to an un-invoiced load)", () => {
    expect(isBilled(null, "Pending")).toBe(false);
  });

  it("is true for status=Paid + null invoiceNumber — THE REAL PROD DATA SHAPE (the exact bug that shipped: all 1271 reconciled rows have invoiceNumber NULL, incl status=Paid)", () => {
    expect(isBilled(null, "Paid")).toBe(true);
  });

  it("is true for each BILLED_INVOICE_STATUSES status with a null number", () => {
    for (const status of ["Invoiced", "Sent", "Overdue"] as const) {
      expect(isBilled(null, status)).toBe(true);
    }
  });

  it("is true when a number is allocated even if status reads Pending (number wins)", () => {
    expect(isBilled("INV-202607-0001", "Pending")).toBe(true);
  });

  it("does not throw on garbage status — undefined/empty status + null number is false", () => {
    expect(isBilled(null, undefined)).toBe(false);
    expect(isBilled(null, "")).toBe(false);
  });

  it("is false for a bogus status like Disputed + null number — the set is the gate", () => {
    expect(isBilled(null, "Disputed")).toBe(false);
  });

  it("BILLED_INVOICE_STATUSES is exactly the four known billed states", () => {
    expect(BILLED_INVOICE_STATUSES).toEqual(["Invoiced", "Sent", "Overdue", "Paid"]);
  });

  it("shares the exact three voidable unpaid statuses with client and server callers", () => {
    expect(INVOICE_STATUSES.map((status) => [status, isVoidableInvoiceStatus(status)])).toEqual([
      ["Pending", false], ["Invoiced", true], ["Sent", true], ["Overdue", true], ["Paid", false],
    ]);
  });
});

/**
 * createInvoice — the auto-email hook (Phase 1a delivery gap) fires ONLY on the
 * atomic-claim winner (created:true), so a re-tap / already-invoiced fast-path /
 * lost race can never double-email. And a rejected auto-email never breaks the
 * result. Uses a mock `tx` (via mocked withOrg) to steer each path. (Dynamic
 * import AFTER the mocks are registered so createInvoice binds to them.)
 */
describe("createInvoice — invoice auto-email hook (C-7 idempotency)", () => {
  const ORG = "org1";
  const FIN = { id: "fin1", grossRate: 100000, invoiceAccessorialCents: 0 };

  // Records the tx handed to the callback so a test can assert on the audit write.
  let lastTx: ReturnType<typeof txFor> | null = null;

  /** Build a mock tx whose calls drive one of the three paths. Carries an
   *  auditLog.create spy so we can assert createInvoice logged inside THIS tx. */
  function txFor(scenario: "created" | "already" | "lostRace") {
    const initialStatus = scenario === "already" ? "Invoiced" : "Pending";
    return {
      load: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "load1", loadNumber: "L-1", customerName: "Broker", customerId: "cus1", status: "Delivered", origin: "A", destination: "B",
            deliveryDate: null, paymentTerms: "Net 30", sourceDocumentKey: null,
            financials: { ...FIN, invoiceStatus: initialStatus, invoiceNumber: scenario === "already" ? "INV-OLD" : null },
          },
        ]),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ value: "1" }]),
      financials: {
        // created → claim matches (count 1); lostRace → nobody's row matches (0).
        updateMany: vi.fn().mockResolvedValue({ count: scenario === "created" ? 1 : 0 }),
        // lostRace re-reads the winner's row.
        findUnique: vi.fn().mockResolvedValue({ invoiceNumber: "INV-WINNER", invoiceStatus: "Invoiced" }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  async function run(scenario: "created" | "already" | "lostRace", actor?: unknown) {
    withOrg.mockImplementation((_org: string, cb: (tx: unknown) => unknown) => {
      lastTx = txFor(scenario);
      return cb(lastTx);
    });
    const { createInvoice } = await import("./invoice");
    return createInvoice("load1", ORG, actor as never);
  }

  beforeEach(() => {
    sendInvoiceEmail.mockReset().mockResolvedValue(true);
    pushInvoiceToQbo.mockReset().mockResolvedValue(undefined);
    isQboConfigured.mockReset().mockReturnValue(false); // isolate the email path from QBO
    withOrg.mockReset();
    captureError.mockReset();
  });

  it("fires the auto-email exactly once on a freshly created invoice (created:true winner)", async () => {
    const res = await run("created");
    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
    expect(sendInvoiceEmail).toHaveBeenCalledTimes(1);
    expect(sendInvoiceEmail).toHaveBeenCalledWith(ORG, "load1");
  });

  it("does NOT auto-email on the already-invoiced fast-path (re-tap of a billed load)", async () => {
    const res = await run("already");
    expect(res.ok).toBe(true);
    expect(res.created).toBeUndefined();
    expect(sendInvoiceEmail).not.toHaveBeenCalled();
  });

  it("does NOT auto-email on the lost-race path (another caller won the atomic claim)", async () => {
    const res = await run("lostRace");
    expect(res.ok).toBe(true);
    expect(res.created).toBeUndefined();
    expect(sendInvoiceEmail).not.toHaveBeenCalled();
  });

  it("a rejected sendInvoiceEmail never breaks createInvoice's result (.catch keeps it best-effort)", async () => {
    sendInvoiceEmail.mockRejectedValue(new Error("mail path blew up"));
    const res = await run("created");
    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
    // still a clean, well-formed result (INV-YYYYMM-0001) despite the mail failure
    expect(res.invoiceNumber).toMatch(/^INV-\d{6}-0001$/);
    expect(captureError).toHaveBeenCalled(); // the rejection was captured, not thrown
  });
});

/**
 * createInvoice — P1 audit-trail. The invoice-number allocation must write ONE
 * "invoice.create" AuditLog row INSIDE the allocation tx, ONLY on the winning
 * (created:true) path — never on the already-invoiced fast-path or a lost race.
 * The row carries the allocated invoiceNumber + loadId, and the caller's actor
 * (web OrgSession) is preserved when passed; omitted → a system actor.
 */
describe("createInvoice — audit trail (P1 invoice.create)", () => {
  const ORG = "org1";
  let lastTx: {
    load: { findMany: ReturnType<typeof vi.fn> };
    $queryRaw: ReturnType<typeof vi.fn>;
    financials: { updateMany: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  } | null = null;

  function txFor(scenario: "created" | "already" | "lostRace") {
    const initialStatus = scenario === "already" ? "Invoiced" : "Pending";
    return {
      load: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "load1", loadNumber: "L-1", customerName: "Broker", customerId: "cus1", status: "Delivered", origin: "A", destination: "B",
            deliveryDate: null, paymentTerms: "Net 30", sourceDocumentKey: null,
            financials: { id: "fin1", grossRate: 100000, invoiceStatus: initialStatus, invoiceNumber: scenario === "already" ? "INV-OLD" : null },
          },
        ]),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ value: "7" }]),
      financials: {
        updateMany: vi.fn().mockResolvedValue({ count: scenario === "created" ? 1 : 0 }),
        findUnique: vi.fn().mockResolvedValue({ invoiceNumber: "INV-WINNER", invoiceStatus: "Invoiced" }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  async function run(scenario: "created" | "already" | "lostRace", actor?: unknown) {
    withOrg.mockImplementation((_org: string, cb: (tx: unknown) => unknown) => {
      lastTx = txFor(scenario);
      return cb(lastTx);
    });
    const { createInvoice } = await import("./invoice");
    return createInvoice("load1", ORG, actor as never);
  }

  beforeEach(() => {
    sendInvoiceEmail.mockReset().mockResolvedValue(true);
    pushInvoiceToQbo.mockReset().mockResolvedValue(undefined);
    isQboConfigured.mockReset().mockReturnValue(false);
    withOrg.mockReset();
    captureError.mockReset();
  });

  it("writes ONE invoice.create audit row on the winning allocation, in the SAME tx, carrying the number", async () => {
    await run("created");
    const create = lastTx!.auditLog.create;
    expect(create).toHaveBeenCalledTimes(1);
    const data = (create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("invoice.create");
    expect(data.entityType).toBe("Financials");
    expect(String(data.changes)).toContain("INV-"); // allocated number serialized into changes
  });

  it("does NOT log on the already-invoiced fast-path", async () => {
    await run("already");
    expect(lastTx!.auditLog.create).not.toHaveBeenCalled();
  });

  it("does NOT log on the lost-race path (count=0 loser never allocated)", async () => {
    await run("lostRace");
    expect(lastTx!.auditLog.create).not.toHaveBeenCalled();
  });

  it("preserves the passed human actor (web path) in the audit row", async () => {
    await run("created", { orgId: ORG, userId: "u42", email: "cfo@acme.com", role: "accountant" });
    const data = (lastTx!.auditLog.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.userId).toBe("u42");
    expect(data.role).toBe("accountant");
  });

  it("falls back to a system actor when no actor is passed", async () => {
    await run("created");
    const data = (lastTx!.auditLog.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.userId).toBe("system:invoice");
    expect(data.role).toBe("system");
  });
});

/**
 * AR-agent substrate (2f): an invoice must belong to a broker (Customer). A load
 * with no customerId is un-chaseable by the AR agent, so createInvoice refuses it
 * with a CLEAN ok:false (not a thrown 500) BEFORE allocating a number. The
 * 20260709070000 backfill makes this vacuous for existing data.
 */
describe("createInvoice — requires a broker (customerId)", () => {
  const ORG = "org1";

  beforeEach(() => {
    sendInvoiceEmail.mockReset().mockResolvedValue(true);
    pushInvoiceToQbo.mockReset().mockResolvedValue(undefined);
    isQboConfigured.mockReset().mockReturnValue(false);
    withOrg.mockReset();
    captureError.mockReset();
  });

  it("returns ok:false (no number allocated) when the load has no customerId", async () => {
    let seqBumped = false;
    withOrg.mockImplementation((_org: string, cb: (tx: unknown) => unknown) =>
      cb({
        load: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "load1", loadNumber: "L-1", customerName: "Broker", customerId: null,
              origin: "A", destination: "B", deliveryDate: null, paymentTerms: "Net 30",
              sourceDocumentKey: null,
              financials: { id: "fin1", grossRate: 100000, invoiceStatus: "Pending", invoiceNumber: null },
            },
          ]),
        },
        $queryRaw: vi.fn().mockImplementation(async () => { seqBumped = true; return [{ value: "1" }]; }),
        financials: { updateMany: vi.fn(), findUnique: vi.fn() },
        auditLog: { create: vi.fn() },
      })
    );
    const { createInvoice } = await import("./invoice");
    const res = await createInvoice("load1", ORG);
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/broker|customer/i);
    // The guard returns BEFORE the atomic counter bump — no number is burned.
    expect(seqBumped).toBe(false);
  });
});

/**
 * createInvoice — COD gate (OWNER RULE, locked). A COD load must NEVER enter the
 * invoice lifecycle: cash is collected by the driver at delivery, so there is no
 * receivable and no invoice to issue. The gate lives in createInvoice itself (the
 * single generation authority shared by web POST /api/invoices and the Telegram
 * /invoice command) — the hidden web Generate button is UX only (C-2). The web
 * route maps ok:false to a 400 carrying this message.
 */
describe("createInvoice — COD gate (owner rule: never invoiced)", () => {
  const ORG = "org1";
  let lastTx: {
    load: { findMany: ReturnType<typeof vi.fn> };
    $queryRaw: ReturnType<typeof vi.fn>;
    financials: { updateMany: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> };
    auditLog: { create: ReturnType<typeof vi.fn> };
  } | null = null;

  function txFor(paymentMethod: string | undefined, invoiceStatus: string, status = "Delivered") {
    return {
      load: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: "load1", loadNumber: "L-1", customerName: "Broker", customerId: "cus1", status, origin: "A", destination: "B",
            deliveryDate: null, paymentTerms: "Net 30", sourceDocumentKey: null, paymentMethod,
            financials: { id: "fin1", grossRate: 100000, invoiceStatus, invoiceNumber: null },
          },
        ]),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ value: "1" }]),
      financials: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ invoiceNumber: "INV-WINNER", invoiceStatus: "Invoiced" }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  async function run(paymentMethod: string | undefined, invoiceStatus = "Pending", status = "Delivered") {
    withOrg.mockImplementation((_org: string, cb: (tx: unknown) => unknown) => {
      lastTx = txFor(paymentMethod, invoiceStatus, status);
      return cb(lastTx);
    });
    const { createInvoice } = await import("./invoice");
    return createInvoice("load1", ORG);
  }

  beforeEach(() => {
    sendInvoiceEmail.mockReset().mockResolvedValue(true);
    pushInvoiceToQbo.mockReset().mockResolvedValue(undefined);
    isQboConfigured.mockReset().mockReturnValue(false);
    withOrg.mockReset();
    captureError.mockReset();
    lastTx = null;
  });

  it("REJECTS generation for a COD load — clean ok:false + human message, ZERO writes", async () => {
    const res = await run("COD");
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/COD load/);
    expect(res.message).toMatch(/cash collected at delivery, no invoice to issue/);
    expect(res.loadId).toBe("load1"); // caller can still deep-link the load
    // NOTHING was allocated or written: no counter bump, no claim, no audit,
    // no QBO push, no auto-email.
    expect(lastTx!.$queryRaw).not.toHaveBeenCalled();
    expect(lastTx!.financials.updateMany).not.toHaveBeenCalled();
    expect(lastTx!.auditLog.create).not.toHaveBeenCalled();
    expect(pushInvoiceToQbo).not.toHaveBeenCalled();
    expect(sendInvoiceEmail).not.toHaveBeenCalled();
  });

  it("the gate fires BEFORE the already-invoiced fast-path — a legacy Paid COD row gets the COD message, not 'Already invoiced: (no number)'", async () => {
    const res = await run("COD", "Paid"); // prod shape: all 105 COD loads sit at Paid, invoiceNumber NULL
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/cash collected at delivery/);
    expect(res.message).not.toMatch(/Already invoiced/);
  });

  it("a BILL load generates normally — the gate doesn't over-reach", async () => {
    const res = await run("BILL");
    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
    expect(res.invoiceNumber).toMatch(/^INV-\d{6}-0001$/);
    expect(lastTx!.financials.updateMany).toHaveBeenCalledTimes(1);
  });

  it("an untagged load (paymentMethod undefined on the read) generates normally — only an explicit COD blocks", async () => {
    const res = await run(undefined);
    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
  });

  it("rejects a non-delivered load before allocating an invoice number", async () => {
    const res = await run("BILL", "Pending", "InTransit");
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/mark it Delivered before invoicing/);
    expect(lastTx!.$queryRaw).not.toHaveBeenCalled();
    expect(lastTx!.financials.updateMany).not.toHaveBeenCalled();
  });

  it("keeps an already-invoiced retry idempotent after the load leaves Delivered", async () => {
    const res = await run("BILL", "Invoiced", "InTransit");
    expect(res.ok).toBe(true);
    expect(res.created).toBeUndefined();
    expect(res.message).toMatch(/Already invoiced/);
    expect(lastTx!.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("createInvoice — per-customer document gate (ACC-2)", () => {
  const ORG = "org1";

  beforeEach(() => {
    sendInvoiceEmail.mockReset().mockResolvedValue(true);
    pushInvoiceToQbo.mockReset().mockResolvedValue(undefined);
    isQboConfigured.mockReset().mockReturnValue(false);
    withOrg.mockReset();
    captureError.mockReset();
  });

  function txFor(requiredInvoiceDocs: string[], signed: boolean) {
    return {
      load: {
        findMany: vi.fn().mockResolvedValue([{
          id: "load1",
          loadNumber: "L-1",
          customerName: "Broker",
          customerId: "cus1",
          customer: { requiredInvoiceDocs },
          status: "Delivered",
          paymentMethod: "BILL",
          origin: "A",
          destination: "B",
          deliveryDate: null,
          paymentTerms: "Net 30",
          sourceDocumentKey: null,
          documents: [],
          inspections: signed ? [{
            status: "Completed",
            pickupSignedAt: new Date(),
            deliverySignedAt: new Date(),
            consignorSignatureKey: "org/consignor",
            pickupDriverSignatureKey: "org/driver",
            consigneeSignatureKey: "org/consignee",
          }] : [],
          financials: { id: "fin1", grossRate: 100000, invoiceStatus: "Pending", invoiceNumber: null },
        }]),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ value: "1" }]),
      financials: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn(),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  it("refuses a missing required signed BOL before allocating a number (C-2)", async () => {
    const tx = txFor(["signed-bol"], false);
    withOrg.mockImplementation((_org: string, cb: (db: unknown) => unknown) => cb(tx));
    const { createInvoice } = await import("./invoice");

    const result = await createInvoice("load1", ORG);

    expect(result).toMatchObject({
      ok: false,
      reason: "missing_invoice_docs",
      missingDocs: ["signed-bol"],
      loadId: "load1",
    });
    expect(result.message).toContain("Missing signed BOL");
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.financials.updateMany).not.toHaveBeenCalled();
  });

  it("an empty customer requirement preserves invoice creation (C-1)", async () => {
    const tx = txFor([], false);
    withOrg.mockImplementation((_org: string, cb: (db: unknown) => unknown) => cb(tx));
    const { createInvoice } = await import("./invoice");
    expect(await createInvoice("load1", ORG)).toMatchObject({ ok: true, created: true });
  });

  it("a fully signed completed BOL satisfies the shipped-on requirement", async () => {
    const tx = txFor(["signed-bol"], true);
    withOrg.mockImplementation((_org: string, cb: (db: unknown) => unknown) => cb(tx));
    const { createInvoice } = await import("./invoice");
    expect(await createInvoice("load1", ORG)).toMatchObject({ ok: true, created: true });
  });
});
