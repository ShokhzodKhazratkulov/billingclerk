/**
 * Invoice generation — the functional keystone. BillingClerk tracks Financials
 * but, until this, never produced an invoice, so AR aged against nothing. This
 * turns a delivered load into a numbered invoice: allocates an invoice number,
 * sets a due date from the load's payment terms, and flips invoiceStatus to
 * 'Invoiced'. No new tables — the Financials columns (invoiceNumber, dueDate,
 * invoiceStatus) already exist and were previously unused.
 *
 * The invoice number is sequential per month: INV-YYYYMM-NNNN, backed by an
 * atomic counter row in AppConfig (key `invoice_seq:YYYYMM`). Allocation +
 * write happen in one Prisma transaction so two near-simultaneous invoices
 * never collide on a number.
 */
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { esc } from "@/lib/telegram/format";
import { isQboConfigured } from "@/lib/qbo/client";
import { pushInvoiceToQbo } from "@/lib/qbo/invoice-sync";
import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { authorizeInvoiceVoidTx } from "@/lib/invoice-void-cutover";
import { captureError } from "@/lib/observe";
import { calculateDueDate } from "@/lib/date-utils";
import { sendInvoiceEmail } from "@/lib/invoice-email";
import { logAction, systemActor } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import {
  missingInvoiceDocs,
  missingInvoiceDocsMessage,
  presentInvoiceDocs,
  type InvoiceDocCode,
} from "@/lib/invoice-gate";
import { invoiceDocumentFactsWithExternalEvidence as invoiceDocumentFacts } from "@/lib/external-inspection/invoice-facts";

/** YYYYMM bucket for the current UTC month. */
function monthBucket(d: Date): string {
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export interface InvoiceResult {
  ok: boolean;
  message: string;
  invoiceNumber?: string;
  /** true only when THIS call allocated a fresh invoice; false/undefined when the
   *  load was already invoiced (fast-path or lost-race). Lets the UI toast
   *  "generated" vs "already exists" truthfully. */
  created?: boolean;
  /** Resolved load id (set on every ok path) — callers deep-link /invoices/<id>. */
  loadId?: string;
  /** Typed ACC-2 refusal. Existing operational refusals leave this undefined. */
  reason?: "missing_invoice_docs";
  missingDocs?: InvoiceDocCode[];
}

// The billed predicate lives in the client-safe src/lib/invoice-status.ts
// (invoice.ts pulls in server-only db/with-org/qbo, so a client component must
// never import from here). Re-exported for server callers that already reach
// for @/lib/invoice.
export { BILLED_INVOICE_STATUSES, isBilled } from "@/lib/invoice-status";

/**
 * Create (or report the existing) invoice for a load. Idempotent: if the load
 * is already invoiced, returns the existing number rather than re-allocating.
 *
 * `actor` (P1 audit-trail) attributes the invoice-number allocation to whoever
 * triggered it: the web route passes its human OrgSession; the Telegram surfaces
 * pass a `systemActor(orgId, "telegram", from-id)`. Omitted → a plain
 * `systemActor(orgId, "invoice")` so the row is still traceable to the org. The
 * audit write happens inside the SAME tx as the atomic claim, ONLY on the winner
 * (count>0) — a lost race / already-invoiced fast-path never logs a duplicate.
 */
export async function createInvoice(
  loadRef: string,
  orgId: string,
  actor?: OrgSession
): Promise<InvoiceResult> {
  const auditActor = actor ?? systemActor(orgId, "invoice");
  // Load + Financials are RLS-governed (P3). The whole DB body — load lookup,
  // monthly-counter bump, financials update — runs in ONE withOrg(orgId) tx so
  // every governed query carries the matching GUC and commits atomically. (The
  // AppConfig counter is NOT governed, but sharing the tx is fine and keeps the
  // counter+invoice write atomic, as before.) The QBO push is network I/O and
  // stays OUTSIDE the tx — never hold a withOrg tx across a fetch.
  const result = await withOrg(orgId, async (tx): Promise<InvoiceResult & { _finId?: string }> => {
    // Resolve the load by id or loadNumber WITHIN the caller's org; refuse on
    // ambiguity (never guess) and never cross tenant boundaries.
    const matches = await tx.load.findMany({
      where: {
        orgId,
        financials: { isNot: null },
        OR: [
          { id: loadRef },
          { loadNumber: loadRef },
          { order: { is: { externalOrderId: loadRef } } },
        ],
      },
      include: {
        financials: true,
        order: { include: { loads: { select: { id: true, status: true } } } },
        customer: { select: { requiredInvoiceDocs: true } },
        documents: { select: { id: true, kind: true, externalInspectionEvidence: true } },
        assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true } },
        inspections: {
          select: {
            status: true,
            pickupSignedAt: true,
            deliverySignedAt: true,
            consignorSignatureKey: true,
            pickupDriverSignatureKey: true,
            consigneeSignatureKey: true,
          },
        },
      },
    });
    if (matches.length === 0) {
      const referencedLoad = await tx.load.findFirst({
        // prisma-not-ok: orderId is nullable; this intentionally selects only normalized Loads.
        where: { id: loadRef, orgId, orderId: { not: null } },
        select: { orderId: true },
      });
      if (referencedLoad?.orderId) {
        const commercialLoad = await tx.load.findFirst({
          where: { orgId, orderId: referencedLoad.orderId, financials: { isNot: null } },
          include: {
            financials: true,
            order: { include: { loads: { select: { id: true, status: true } } } },
            customer: { select: { requiredInvoiceDocs: true } },
            documents: { select: { id: true, kind: true, externalInspectionEvidence: true } },
            assignedVehicles: { where: { voidedAt: null }, select: { id: true, rawVin: true, normalizedVin: true } },
            inspections: {
              select: {
                status: true,
                pickupSignedAt: true,
                deliverySignedAt: true,
                consignorSignatureKey: true,
                pickupDriverSignatureKey: true,
                consigneeSignatureKey: true,
              },
            },
          },
        });
        if (commercialLoad) matches.push(commercialLoad);
      }
    }
    if (matches.length === 0) return { ok: false, message: `❌ No load found matching '${loadRef}'.` };
    if (matches.length > 1)
      return { ok: false, message: `⚠️ ${matches.length} loads match '${loadRef}'. Use the exact load id.` };

    const load = matches[0];
    const fin = load.financials;
    if (!fin) return { ok: false, message: `Load ${loadRef} has no financials to invoice.` };

    // OWNER RULE (locked): a COD load must NEVER enter the invoice lifecycle —
    // cash is collected by the driver at delivery, so there is no receivable and
    // no invoice to issue. Enforced HERE (the single generation authority shared
    // by web POST /api/invoices and the Telegram /invoice command) so no surface
    // can mint a number/due date for a cash load (C-2 — the hidden web button is
    // UX only). Placed BEFORE the already-invoiced fast-path deliberately: the
    // 105 legacy COD rows sit at invoiceStatus "Paid" with a NULL invoiceNumber,
    // and reporting "Already invoiced: (no number)" on those would be misleading
    // — this message states the actual rule. Same clean ok:false idiom as the
    // no-broker guard below (web route maps it to a 400 with this message).
    if (isDriverCollectionMethod(load.paymentMethod)) {
      return {
        ok: false,
        message: `COD load ${esc(load.loadNumber ?? load.id)} — cash collected at delivery, no invoice to issue.`,
        loadId: load.id,
      };
    }

    // AR-agent substrate: an invoice must belong to a broker (Customer) — the AR
    // agent scans + duns per broker, so an invoice with no customerId would be
    // un-chaseable. The 20260709070000 backfill links every existing load to a
    // Customer, so this is vacuous for current data; it guards a future load that
    // slipped through with no broker. A clean ok:false (not a thrown 500) — the
    // fix is "set the broker on the load", a data error the caller can act on.
    if (!load.customerId) {
      return {
        ok: false,
        message: `Load ${esc(load.loadNumber ?? load.id)} has no broker/customer — set one before invoicing.`,
        loadId: load.id,
      };
    }

    // Fast-path read: if it already carries an invoice state, return it. This is
    // an optimization only — it is NOT the concurrency guard (two callers can both
    // read "Pending" here under READ COMMITTED). The real guard is the atomic
    // claim (updateMany) below: only the writer whose conditional update matches a
    // row proceeds, so a double-click or a web+bot race can never double-allocate
    // or double-push to QBO. ("Invoiced" is the system-allocated state; a manual
    // Sent/Overdue/Paid is also already-billed and must not be re-numbered.)
    const ALREADY = ["Invoiced", "Sent", "Overdue", "Paid"];
    if (ALREADY.includes(fin.invoiceStatus)) {
      return {
        ok: true,
        message: `Already invoiced: ${esc(fin.invoiceNumber ?? "(no number)")} (${esc(fin.invoiceStatus)}).`,
        invoiceNumber: fin.invoiceNumber ?? undefined,
        loadId: load.id,
      };
    }

    // Invoice eligibility is a server rule, not a hidden-button convention.
    // It follows the billed fast path so retries stay idempotent even if a billed
    // load was later moved out of Delivered.
    const incompleteLoad = load.order?.loads.find((orderLoad) => orderLoad.status !== "Delivered");
    if (load.status !== "Delivered" || incompleteLoad) {
      return {
        ok: false,
        message: incompleteLoad
          ? `Order ${esc(load.order?.externalOrderId ?? load.loadNumber ?? load.id)} still has an undelivered Load — deliver every Load before invoicing.`
          : `Load ${esc(load.loadNumber ?? load.id)} is ${esc(load.status)} — mark it Delivered before invoicing.`,
        loadId: load.id,
      };
    }

    // ACC-2 document eligibility is a SERVER rule, not a disabled-button
    // convention (C-2). It follows the billed retry fast-path above so an
    // already-issued invoice remains idempotently readable even if evidence is
    // later unavailable. No sequence number is burned on refusal.
    const requiredDocs = load.customer?.requiredInvoiceDocs ?? [];
    const presentDocs = presentInvoiceDocs(invoiceDocumentFacts(load));
    const missingDocs = missingInvoiceDocs(requiredDocs, presentDocs);
    if (missingDocs.length > 0) {
      return {
        ok: false,
        reason: "missing_invoice_docs",
        missingDocs,
        message: `Load ${esc(load.loadNumber ?? load.id)} — ${missingInvoiceDocsMessage(missingDocs)} before invoicing.`,
        loadId: load.id,
      };
    }

    // ACC-6 lock order: accessorial mutations and invoice creation serialize on
    // this exact Financials row. Keep the lock after every eligibility refusal so
    // rejected requests remain read-only. SELECT the money projection as part of
    // the locking statement: under READ COMMITTED, a waiter receives the latest
    // committed row after an in-flight accessorial mutation releases this lock.
    const lockedRows = await tx.$queryRaw<Array<{
      grossRate: number;
      invoiceAccessorialCents: number;
      invoiceStatus: string;
      invoiceNumber: string | null;
      invoiceVoidedAt: Date | null;
      qboDocId: string | null;
    }>>`
      SELECT "grossRate", "invoiceAccessorialCents", "invoiceStatus", "invoiceNumber", "invoiceVoidedAt", "qboDocId"
      FROM "Financials"
      WHERE id = ${fin.id} AND "orgId" = ${orgId}
      FOR UPDATE
    `;
    const lockedFin = lockedRows[0];
    const lockedStatus = lockedFin?.invoiceStatus ?? fin.invoiceStatus;
    if (ALREADY.includes(lockedStatus)) {
      const lockedNumber = lockedFin?.invoiceNumber ?? fin.invoiceNumber;
      return {
        ok: true,
        message: `Already invoiced: ${esc(lockedNumber ?? "(no number)")} (${esc(lockedStatus)}).`,
        invoiceNumber: lockedNumber ?? undefined,
        loadId: load.id,
      };
    }
    if (lockedFin?.invoiceVoidedAt) {
      if (lockedFin.qboDocId) return { ok: false, message: "This voided invoice is linked to QuickBooks. Reissue requires an explicit external reconciliation decision; its link and history were preserved." };
      await authorizeInvoiceVoidTx(tx);
    }
    const grossRate = lockedFin?.grossRate ?? fin.grossRate;
    const invoiceAccessorialCents = lockedFin?.invoiceAccessorialCents ?? fin.invoiceAccessorialCents ?? 0;

    const now = new Date();
    const bucket = monthBucket(now);
    // Per-ORG counter: two tenants invoicing in the same month must NOT share a
    // sequence (that would collide their invoice numbers). Scope the key by orgId.
    const seqKey = `invoice_seq:${bucket}:${orgId}`;

    // dueDate = (deliveryDate or now) + payment terms, day-granular UTC.
    // calculateDueDate (date-utils.ts) is the single terms→due-date authority:
    // Net-X, "X business days", quick-pay (2 business days), COD/due-on-receipt.
    // Base is normalized to UTC midnight first so the stored due date stays
    // day-granular regardless of the delivery timestamp's time-of-day.
    const base = load.deliveryDate ?? now;
    const baseDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()));
    const dueDate = calculateDueDate(baseDay, load.paymentTerms ?? "net 30");

    // ATOMIC counter bump: one SQL statement (INSERT … ON CONFLICT DO UPDATE …
    // RETURNING) so the sequence can never be double-bumped by a read-then-write
    // gap under contention. A burned/gapped number is harmless (invoice sequences
    // may legally have gaps); double-allocating the SAME number is what we prevent.
    // id + updatedAt are NOT NULL with no DB default (Prisma fills them app-side),
    // so a raw INSERT must supply them: a uuid id (any unique string is fine — the
    // column is String) and now() for updatedAt. ON CONFLICT only UPDATEs value +
    // updatedAt, never the id, so re-bumps keep the original row.
    const seqRows = await tx.$queryRaw<Array<{ value: string }>>`
      INSERT INTO "AppConfig" ("id", "key", "value", "isSecret", "updatedAt")
      VALUES (gen_random_uuid()::text, ${seqKey}, '1', false, now())
      ON CONFLICT ("key") DO UPDATE
        SET "value" = ((COALESCE(NULLIF("AppConfig"."value", ''), '0'))::int + 1)::text,
            "updatedAt" = now()
      RETURNING "value"`;
    const next = parseInt(seqRows[0]?.value ?? "1", 10) || 1;
    const invoiceNumber = `INV-${bucket}-${String(next).padStart(4, "0")}`;

    // ATOMIC claim: flip to Invoiced ONLY if the row is still un-invoiced. Two
    // concurrent callers both reach here, but exactly one updateMany matches the
    // (notIn ALREADY) predicate and gets count=1; the loser gets count=0, re-reads
    // the now-invoiced row, and returns it WITHOUT a _finId — so the QBO push runs
    // exactly once and no second invoice is created. This is the real guard; the
    // disabled web button only covers one tab and does nothing for the web+bot race.
    // P-DASH.0: stamp invoicedAt at the SAME atomic claim that allocates the
    // number — so it's set exactly once, on the one writer that wins the race
    // (the loser's count=0 path never touches it). Billing-Lag reads
    // invoicedAt − deliveryDate; a true invoice-anchored DSO reads
    // invoicedAt → paidDate. The already-invoiced fast-path above returns before
    // here. Explicit reissue after a void receives a new number and issue date.
    const claim = await tx.financials.updateMany({
      where: { id: fin.id, invoiceStatus: { notIn: ALREADY } }, // prisma-not-ok: invoiceStatus NOT NULL — no NULL row to drop
      data: { invoiceStatus: "Invoiced", invoiceNumber, dueDate, invoicedAt: now, invoiceVoidedAt: null },
    });
    if (claim.count === 0) {
      // Lost the race — another caller invoiced this load between our read and our
      // claim. Return the winning invoice; do NOT carry _finId (no second QBO push).
      const fresh = await tx.financials.findUnique({ where: { id: fin.id }, select: { invoiceNumber: true, invoiceStatus: true } });
      return {
        ok: true,
        message: `Already invoiced: ${esc(fresh?.invoiceNumber ?? "(no number)")} (${esc(fresh?.invoiceStatus ?? "Invoiced")}).`,
        invoiceNumber: fresh?.invoiceNumber ?? undefined,
        loadId: load.id,
      };
    }

    // P1 audit-trail: the invoice-number allocation + status flip is now
    // traceable. Logged INSIDE this tx (AuditLog is RLS-governed — the withOrg
    // GUC is set here) and ONLY on this winning path — the already-invoiced
    // fast-path and the lost-race count=0 branch both returned above.
    // Reissue must retain a durable receipt before clearing the explicit void.
    // Ordinary initial issuance retains its existing audit policy.
    const invoiceAudit = {
      action: "invoice.create",
      entityType: "Financials",
      entityId: fin.id,
      changes: { after: { loadId: load.id, invoiceNumber, invoiceStatus: "Invoiced", dueDate } },
      route: "createInvoice",
    };
    if (lockedFin?.invoiceVoidedAt) {
      await logActionCritical(auditActor, invoiceAudit, tx);
    } else {
      await logAction(auditActor, invoiceAudit, tx);
    }

    const due = dueDate.toISOString().slice(0, 10);
    return {
      ok: true,
      created: true, // this call did the allocation (the only path that pushes QBO)
      invoiceNumber,
      loadId: load.id,
      _finId: fin.id, // carried out so the QBO push (outside the tx) knows the row
      // Telegram parse_mode:"HTML" string (web success toasts compose their own
      // text from invoiceNumber and never render this). Dynamic values escaped —
      // paymentTerms/customerName are user/OCR-controlled.
      message:
        `🧾 <b>Invoice ${esc(invoiceNumber)}</b>\n` +
        `${esc(load.customerName)} — load ${esc(load.loadNumber ?? load.id)}\n` +
        `${esc(load.origin)} → ${esc(load.destination)}\n` +
        `Amount: ${formatUSD(invoiceFaceValueCents(grossRate, invoiceAccessorialCents))}\n` +
        `Terms: ${esc(load.paymentTerms ?? "Net 30")} · Due: ${due}` +
        (load.sourceDocumentKey ? `\n<i>Original rate-con on file.</i>` : ""),
    };
  });

  // Best-effort push to QuickBooks, OUTSIDE the tx (network I/O). Dormant unless
  // QBO creds + the org are connected. Never let a QBO failure break invoice
  // creation — the sync cron retries unsynced invoices. Only push a freshly
  // created invoice (has _finId); skip the "already invoiced" / error returns.
  if (result.ok && result._finId && isQboConfigured()) {
    // Best-effort, but DON'T swallow silently: pushInvoiceToQbo handles its own
    // QBO-API errors internally (marks qboStatus=Error, the sync cron retries
    // qboDocId-null rows), so a throw HERE is an unexpected failure — e.g. the
    // withOrg DB read inside it being rejected under rls_app. Log it instead of
    // a blind catch, or that failure mode is completely invisible.
    await pushInvoiceToQbo(orgId, result._finId).catch((e) =>
      captureError(e, { scope: "invoice.pushAfterCreate", extra: { orgId, financialsId: result._finId } })
    );
  }

  // Auto-email the invoice PDF to the broker (Phase 1a delivery gap) — the step
  // that finally lets the invoice LEAVE the building. Same post-tx, best-effort
  // shape as the QBO push: OUTSIDE the tx (network I/O), never blocks or breaks
  // invoice creation. Fires ONLY on created:true (the atomic-claim winner that
  // carries _finId) — so a double-click / web+bot race / already-invoiced fast-
  // path can never double-email. sendInvoiceEmail never throws (it wraps), but
  // .catch() is belt-and-suspenders so a rejection can never break the result.
  // The OCR-unverified-email security gate is enforced INSIDE sendInvoiceEmail.
  if (result.ok && result.created && result.loadId) {
    await sendInvoiceEmail(orgId, result.loadId).catch((e) =>
      captureError(e, { scope: "invoice.emailAfterCreate", extra: { orgId, loadId: result.loadId } })
    );
  }

  // Strip the internal _finId before returning to callers.
  const { _finId, ...clean } = result;
  void _finId;
  return clean;
}
