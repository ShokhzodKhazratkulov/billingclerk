/**
 * Customer/Broker resolution (P2). The Customer table is the relational source of
 * truth; Load.customerName is a denormalized display cache. Every load write
 * resolves a Customer by (orgId, name) — creating it on first sight — and stamps
 * Load.customerId, so per-broker AR aging, contact, and terms have a real entity
 * to hang off. Dedupe-on-name (the @@unique([orgId,name])) stops two spellings
 * silently splitting a broker's balance.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import prisma from "./db";
import { dayNumberUTC } from "./date-utils";
import { isUniqueViolation } from "./prisma-errors";
import { countsForInvoiceAr, invoiceArForLoad, isOpenInvoiceAr } from "./invoice-ar";
import { invoiceFaceValueCents } from "./money";
import {
  INVOICE_DEFAULT_REQUIRED_DOCS_KEY,
  parseDefaultRequiredInvoiceDocs,
} from "./invoice-gate";

export type Db = Prisma.TransactionClient | typeof prisma;

// Simple format check for the OCR/rate-con-extracted broker email (Phase 1a
// delivery gap). Intentionally lenient (RFC-adjacent, not exhaustive) — this is
// a "is this plausibly an email, not OCR garbage" gate, not a deliverability
// check. Reused so resolveCustomerId's create/match logic and its one console.warn
// stay a single source of truth.
const emailCheck = z.string().email();

/** Validate a candidate broker email. Returns the trimmed address if it looks
 *  like a real email, or null otherwise — NEVER throws. Invalid/garbage input
 *  (a common OCR outcome) is expected and must never block load ingestion or
 *  creation, so this only warns once per call, it does not captureError. */
function validEmailOrNull(email: string | null | undefined): string | null {
  const clean = email?.trim();
  if (!clean) return null;
  const result = emailCheck.safeParse(clean);
  if (!result.success) {
    console.warn(`[resolveCustomerId] dropped invalid brokerEmail: ${JSON.stringify(clean)}`);
    return null;
  }
  return result.data;
}

/**
 * Resolve (or create) the Customer for a name within an org, returning its id AND
 * its blocklist status. Returns null for an empty/whitespace name (a load with no
 * customer keeps a null customerId). Idempotent: an existing (orgId, name) is
 * reused, never duplicated. Callers use `status` to gate booking a Blocked broker
 * (web hard-block on create; bot soft-flag → needsReview). Run inside the caller's
 * withOrg(orgId) tx so RLS applies.
 *
 * `email` (Phase 1a delivery gap — optional, third arg) is the broker email
 * parsed off the rate-con by the AI, so invoices can eventually auto-email. It is
 * OCR output — expected to sometimes be garbage or absent — so an invalid/blank
 * value is dropped silently (warn, never throw) and behaves exactly like the
 * no-email path. On CREATE, a valid email seeds the new Customer. On an existing
 * MATCH, a valid email fills the row ONLY if its current email is null/empty —
 * an owner-curated AP email must never be overwritten by a later OCR read.
 */
export async function resolveCustomerId(
  orgId: string,
  name: string | null | undefined,
  db: Db,
  email?: string | null,
): Promise<{ id: string; status: string } | null> {
  const clean = name?.trim();
  if (!clean) return null;
  const cleanEmail = validEmailOrNull(email);

  // Read-then-write (not a single upsert): whether an existing row's email
  // should be touched depends on ITS current value, which a bare upsert's
  // unconditional `update` can't branch on. Runs inside the caller's withOrg tx,
  // so this stays consistent with the rest of that transaction's isolation.
  const existing = await db.customer.findUnique({
    where: { orgId_name: { orgId, name: clean } },
    select: { id: true, status: true, email: true },
  });

  if (!existing) {
    // CREATE: seed email when we have a valid one; omit (column default/null)
    // otherwise — matches the pre-existing no-email behavior exactly. An OCR-
    // seeded email is stamped emailSource="parsed" so the invoice auto-send gate
    // NEVER treats it as a confirmed recipient until an owner curates it.
    //
    // R2-F2 (D-2026-0829-2, C-7, fourth instance): this create runs inside
    // the CALLER's open withOrg tx (see the function header). A caught
    // unique violation still leaves that transaction ABORTED — the re-read
    // below would fail 25P02 on the same connection, killing the caller's
    // ENTIRE load-create transaction under a same-broker first-sight race
    // instead of recovering as the comment below promises. SAVEPOINT-isolate
    // the create so a caught conflict rolls back ONLY it (the house pattern,
    // `pipeline-alarms.ts#fireAlarm`). `typeof prisma` also exposes
    // `$executeRaw`, so this type-checks for both halves of `Db`.
    await db.$executeRaw`SAVEPOINT customer_create`;
    try {
      const defaultDocs = parseDefaultRequiredInvoiceDocs(
        (await db.orgConfig.findUnique({
          where: { orgId_key: { orgId, key: INVOICE_DEFAULT_REQUIRED_DOCS_KEY } },
          select: { value: true },
        }))?.value
      );
      const customer = await db.customer.create({
        // AR-agent substrate: default paymentTerms to "Net 30" on create. A broker
        // with NO terms leaves calculateDueDate to fall back to Net 30 anyway, but
        // an explicit stored default makes the AR agent's per-broker due-date math
        // and the Contact Book read the same value instead of an ambiguous null.
        data: {
          orgId,
          name: clean,
          paymentTerms: "Net 30",
          // Omit the empty value so the schema/DB default remains the source of
          // truth for tenants with no configured gate.
          ...(defaultDocs.length > 0 ? { requiredInvoiceDocs: defaultDocs } : {}),
          ...(cleanEmail ? { email: cleanEmail, emailSource: "parsed" } : {}),
        },
        select: { id: true, status: true },
      });
      await db.$executeRaw`RELEASE SAVEPOINT customer_create`;
      return { id: customer.id, status: customer.status };
    } catch (e) {
      // The old single-upsert was atomic and could never fail on a race; this
      // two-step read-then-write reopened that window (two concurrent first-
      // sight loads for the SAME new broker both see `existing===null`). Do NOT
      // let that surface as a 409 to the load-create caller — recover exactly
      // like upsert would have: the loser re-reads the winner's row and applies
      // the same match-fill rule below instead of throwing.
      if (!isUniqueViolation(e)) throw e;
      await db.$executeRaw`ROLLBACK TO SAVEPOINT customer_create`;
      const winner = await db.customer.findUniqueOrThrow({
        where: { orgId_name: { orgId, name: clean } },
        select: { id: true, status: true, email: true },
      });
      return resolveAgainstExisting(db, winner, cleanEmail);
    }
  }

  return resolveAgainstExisting(db, existing, cleanEmail);
}

/** MATCH-branch shared by the normal path and the create-race recovery: fill
 *  email ONLY if the existing value is null/empty AND we have a valid new one.
 *  Never overwrite a non-empty existing email (owner-curated AP contact
 *  outranks OCR). Otherwise this is a no-op — the same no-write behavior the
 *  old upsert's `update: {}` had when there was nothing to fill. */
async function resolveAgainstExisting(
  db: Db,
  existing: { id: string; status: string; email: string | null },
  cleanEmail: string | null,
): Promise<{ id: string; status: string }> {
  if (cleanEmail && !existing.email?.trim()) {
    const updated = await db.customer.update({
      where: { id: existing.id },
      // Stamp provenance alongside the fill: this email came from OCR, not a
      // human, so emailSource="parsed" keeps the auto-send gate closed on it.
      data: { email: cleanEmail, emailSource: "parsed" },
      select: { id: true, status: true },
    });
    return { id: updated.id, status: updated.status };
  }
  return { id: existing.id, status: existing.status };
}

/**
 * Should a broker pick overwrite the current paymentTerms field? Yes when the field
 * is empty, or still holds the value the LAST broker-autofill wrote (so switching
 * broker A→B replaces A's default with B's). No when it holds an OCR-parsed or
 * hand-typed value (lastAuto is "" in that case, and a non-empty field that doesn't
 * equal lastAuto is the human's — never clobber it). Pure so it's unit-tested apart
 * from the form. (Fixes: switching broker kept the previous broker's autofilled terms.)
 */
export function shouldOverwriteTerms(current: string, lastAuto: string): boolean {
  const cur = current.trim();
  return cur === "" || cur === lastAuto.trim();
}

/** Per-broker AR aging in integer cents (open invoices only), bucketed by
 *  days-past-due — the classic collections view, now sliced per broker. Same
 *  bucket boundaries as the dashboard's arAging (0-30 current, then 31-60/61-90/
 *  90+) so the two never disagree. */
export interface BrokerAging {
  current: number; // 0-30 days past due (or not yet due / no due date) — open
  d31_60: number;
  d61_90: number;
  d90plus: number;
}

/** One load under a broker, for the expand-row drill-down (the Billing↔Customers
 *  bridge): click a broker, see their actual loads + invoice state, jump to bill. */
export interface BrokerLoad {
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string | null;
  destination: string | null;
  grossRate: number; // cents
  invoiceStatus: string | null;
  invoiceNumber: string | null;
  dueDate: string | null; // ISO
  paidDate: string | null; // ISO
  paymentReference: string | null; // payer's remittance ref (Manheim pay#, Syngin VENDPYMT#, TriumphPay Ref#, …)
}

export interface CustomerAR {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  mcNumber: string | null;
  paymentTerms: string | null;
  creditLimitCents: number | null;
  status: string;
  blocklistNote: string | null;
  openCount: number; // open (not Paid) invoices
  owedCents: number; // sum of open invoice gross
  pastDueCents: number;
  pastDueCount: number;
  oldestPastDueDays: number; // age of the oldest PAST-DUE invoice — who to call first (0 if none)
  // Days until the SOONEST not-yet-due open invoice (the next payment to expect).
  // null = nothing upcoming (all open invoices are past due, or none have a due
  // date). Distinct from oldestPastDueDays, which is the worst LATE invoice. The
  // AR view shows whichever is relevant: overdue rows lead with how late; current
  // rows lead with how soon. Same day-granular authority as the cron (date-utils).
  nextDueDays: number | null;
  // ── P-C.2 enrichment: the broker COMMAND-CENTER fields ──
  aging: BrokerAging; // per-broker 0-30/31-60/61-90/90+ on OPEN invoices (cents)
  avgDaysToPay: number | null; // mean (paidDate − dueDate) over PAID invoices; null if none paid
  lastPaidDate: string | null; // ISO of the most recent paidDate; null if never paid
  lifetimeLoads: number; // total loads ever for this broker (all statuses)
  lifetimeRevenueCents: number; // sum of grossRate across ALL their loads
  onTimePct: number | null; // % of paid invoices paid on/before dueDate; null if none paid w/ a due date
  loads: BrokerLoad[]; // the broker's loads, for the expand-row drill-down (newest first)
}

/**
 * AR rollup per customer (P2). For each customer, aggregate their loads'
 * financials: how many invoices are OPEN (any status that isn't Paid), the total
 * owed, and how much/many are past due (dueDate < now). This is the "who owes me
 * / who to call Monday" screen that a bare customerName string made impossible.
 * Runs inside withOrg(orgId) so RLS applies.
 *
 * "Open" = the canonical isOpenInvoice rule the whole app agrees on (billing
 * totalUnpaid, dashboard arAging): a load owes you the moment it has financials
 * and invoiceStatus !== "Paid" — Pending / Sent / Overdue / Invoiced all count.
 * (Earlier this matched ONLY "Invoiced", so a delivered-but-not-yet-formally-
 * invoiced load — the normal case — silently dropped its real balance off this
 * screen while the Billing tab still showed it unpaid. The two screens now agree.)
 */
export async function customerARRollup(
  orgId: string,
  db: Db,
  customerId?: string,
): Promise<CustomerAR[]> {
  const now = new Date();
  const customers = await db.customer.findMany({
    where: { orgId, ...(customerId ? { id: customerId } : {}) },
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, contactName: true, email: true, phone: true, mcNumber: true,
      paymentTerms: true, creditLimitCents: true, status: true, blocklistNote: true,
      // ALL loads (P-C.2): open invoices drive owed/aging/past-due, while paid +
      // every load drive lifetime + payment-behavior. One fetch, split in JS, also
      // feeds the expand-row drill-down. orderBy createdAt desc → newest first.
      loads: {
        where: { financials: { isNot: null } }, // must have a money row to matter
        orderBy: { createdAt: "desc" },
        select: {
          id: true, loadNumber: true, status: true, origin: true, destination: true,
          // OWNER RULE (locked): selected so the AR/aging + payment-behavior math
          // below can EXCLUDE COD loads (cash at delivery, off the AR books).
          paymentMethod: true,
          financials: { select: { id: true, invoiceVoidedAt: true, invoicedAt: true, grossRate: true, invoiceAccessorialCents: true, paidAmountCents: true, writeOffCents: true, dueDate: true, paidDate: true, invoiceStatus: true, invoiceNumber: true, paymentReference: true } },
        },
      },
    },
  });

  // One day-granular authority (date-utils) for BOTH past-due age and days-to-due,
  // so the AR chip can never disagree with the cron's overdue math.
  const todayDay = dayNumberUTC(now);
  const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

  const rows = customers.map((c) => {
    let owedCents = 0, openCount = 0, pastDueCents = 0, pastDueCount = 0;
    let oldestPastDue: Date | null = null; // worst LATE invoice (max age)
    let soonestUpcoming: Date | null = null; // next NOT-yet-due invoice (min days)
    const aging: BrokerAging = { current: 0, d31_60: 0, d61_90: 0, d90plus: 0 };

    // Lifetime + payment-behavior accumulators (over ALL loads, not just open).
    let lifetimeRevenueCents = 0;
    let lastPaid: Date | null = null;
    let payDaysSum = 0, paidWithDue = 0, onTimeCount = 0;

    const loads: BrokerLoad[] = [];

    for (const l of c.loads) {
      const f = l.financials;
      if (!f) continue;
      // Keep operational history in the drill. Cancellation leaves an issued
      // invoice collectible; only the separate lifetime operational metric skips it.
      loads.push({
        id: l.id, loadNumber: l.loadNumber, status: l.status, origin: l.origin, destination: l.destination,
        grossRate: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents), invoiceStatus: f.invoiceStatus, invoiceNumber: f.invoiceNumber,
        dueDate: iso(f.dueDate), paidDate: iso(f.paidDate),
        paymentReference: f.paymentReference,
      });
      if (l.status !== "Cancelled") lifetimeRevenueCents += invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents);
      if (!countsForInvoiceAr(l)) continue;

      // OWNER RULE (locked): a COD load is collected as cash at delivery and settled
      // with the driver OFF-system — it is off the AR books. It still counts toward
      // the drill-down list + lifetime revenue above (the broker DID book it), but
      // it must leave EVERY AR accumulator below: owed/open/past-due/aging (it can't
      // be "past due" — there's no receivable to collect) AND the payment-behavior
      // stats (its dueDate→paidDate reads as a fake same-day on-time payment that
      // would flatter the broker's avgDaysToPay/onTimePct — the same poison the AR
      // agent's paid-history exclusion avoids). Skip all of it for COD.
      if (isDriverCollectionMethod(l.paymentMethod)) continue;

      const isPaid = f.invoiceStatus === "Paid";
      if (isPaid) {
        // Payment behavior: how fast + how on-time this broker pays.
        if (f.paidDate && (!lastPaid || f.paidDate > lastPaid)) lastPaid = f.paidDate;
        if (f.paidDate && f.dueDate) {
          const days = dayNumberUTC(new Date(f.paidDate)) - dayNumberUTC(new Date(f.dueDate));
          payDaysSum += days; // positive = paid late, negative/0 = on or before due
          paidWithDue += 1;
          if (days <= 0) onTimeCount += 1;
        }
        if (!isOpenInvoiceAr(l)) continue;
      }

      // OPEN invoice (not Paid): owed, past-due, aging bucket.
      if (!isOpenInvoiceAr(l)) continue;
      const openCents = invoiceArForLoad(l);
      openCount += 1;
      owedCents += openCents;
      if (!f.dueDate) {
        aging.current += openCents; // no due date → treat as current
        continue;
      }
      const dpd = todayDay - dayNumberUTC(new Date(f.dueDate)); // days past due (neg = future)
      if (dpd <= 30) aging.current += openCents;
      else if (dpd <= 60) aging.d31_60 += openCents;
      else if (dpd <= 90) aging.d61_90 += openCents;
      else aging.d90plus += openCents;

      if (dpd > 0) {
        pastDueCount += 1;
        pastDueCents += openCents;
        if (!oldestPastDue || f.dueDate < oldestPastDue) oldestPastDue = f.dueDate;
      } else if (!soonestUpcoming || f.dueDate < soonestUpcoming) {
        soonestUpcoming = f.dueDate;
      }
    }

    const oldestPastDueDays = oldestPastDue ? todayDay - dayNumberUTC(oldestPastDue) : 0;
    const nextDueDays = soonestUpcoming ? dayNumberUTC(soonestUpcoming) - todayDay : null;
    const avgDaysToPay = paidWithDue > 0 ? Math.round(payDaysSum / paidWithDue) : null;
    const onTimePct = paidWithDue > 0 ? Math.round((onTimeCount / paidWithDue) * 100) : null;

    return {
      id: c.id, name: c.name, contactName: c.contactName, email: c.email, phone: c.phone,
      mcNumber: c.mcNumber, paymentTerms: c.paymentTerms, creditLimitCents: c.creditLimitCents,
      status: c.status, blocklistNote: c.blocklistNote,
      openCount, owedCents, pastDueCount, pastDueCents, oldestPastDueDays, nextDueDays,
      aging, avgDaysToPay, lastPaidDate: iso(lastPaid), lifetimeLoads: loads.length,
      lifetimeRevenueCents, onTimePct, loads,
    };
  });

  // Default-sort so the most-overdue broker floats to the top (who to call first),
  // then by total owed; fully-current brokers fall to the bottom alphabetically.
  rows.sort((a, b) =>
    b.oldestPastDueDays - a.oldestPastDueDays ||
    b.owedCents - a.owedCents ||
    a.name.localeCompare(b.name)
  );
  return rows;
}

/**
 * ACC-10 single-customer exposure. This deliberately delegates to the exact AR
 * rollup authority with a customer-scoped query; it is not a second balance
 * formula, and it does not load the other hundreds of customers on each booking.
 */
export async function creditExposureCents(
  orgId: string,
  customerId: string,
  db: Db,
): Promise<number | null> {
  const [customer] = await customerARRollup(orgId, db, customerId);
  return customer?.owedCents ?? null;
}
