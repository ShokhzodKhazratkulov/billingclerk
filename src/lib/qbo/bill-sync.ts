/**
 * QBO Bill push — settlements → QBO vendor Bills (1099), P2-1 / Phase B
 * (financial-architecture-audit §P2). The AP mirror of invoice-sync.ts: where
 * that pushes a Financials row up as an Invoice (money the org is OWED), this
 * pushes a finalized Settlement up as a Bill (money the org OWES a driver), with
 * the driver as a 1099-flagged QBO Vendor. Makes January's 1099s a QBO report.
 *
 * Direction of money (identical boundary discipline to invoice-sync):
 *   - BillingClerk stores money as integer CENTS (money.ts).
 *   - The QBO API speaks DOLLARS.
 * Every amount crossing into QBO goes through centsToQboAmount() at THIS boundary
 * (one conversion point); cents are NEVER sent to QBO. The statement totals come
 * from the pure settlement authorities (grossPay / computePayable in
 * settlement.ts) — this module re-derives nothing.
 *
 * DORMANT-BY-DESIGN: every entry point guards isQboConfigured() and no-ops when
 * false. This ships before the org has a QBO subscription.
 *
 * Network I/O NEVER runs inside a withOrg interactive tx (the house rule restated
 * at invoice-sync.ts:21-24): a withOrg tx would pin a pooled connection across the
 * Intuit round-trip + token-refresh latency. So every DB access here is its own
 * SHORT withOrg tx and the qboFetch() calls happen BETWEEN those txns.
 *
 * Idempotency: a Settlement row with qboBillId already set has been pushed; we
 * return early and never create a duplicate QBO Bill. Two more layers behind that
 * (adopt-by-DocNumber, Intuit requestid) mirror invoice-sync's three-layer guard.
 */
import { qboFetch, isQboConfigured } from "@/lib/qbo/client";
import { getOrgConfig, setOrgConfig } from "@/lib/org-config";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";
import { ensureDriverClass } from "@/lib/qbo/class-sync";
import { recordPushFailure } from "@/lib/qbo/sync-health";
import {
  computePayable,
  type SettlementLineKind,
} from "@/lib/settlement";
import { parseRecurringSourceSnapshot } from "@/lib/settlement-assembly";
import { parseTripSettlementSnapshot } from "@/lib/settlement-trip";
import {
  billDocNumber,
  mapSettlementToBill,
  shouldPushBill,
  type BillLine,
  type BillSettlement,
} from "@/lib/qbo/bill-mapper";
export {
  billDocNumber,
  centsToQboAmount,
  mapSettlementToBill,
  shouldPushBill,
  type BillLine,
  type BillSettlement,
} from "@/lib/qbo/bill-mapper";

export interface QboBillPushResult {
  ok: boolean;
  skipped?: boolean;
  qboBillId?: string;
  message: string;
}

// OrgConfig key caching the org's expense Account ref for driver-pay Bill lines
// (not a secret — a QBO chart-of-accounts reference the org already exposes).
const QBO_BILL_ACCOUNT_REF_KEY = "qbo_bill_account_ref";

// The expense account we resolve/create Bill lines against. Both name + type are
// used to find-or-create it (QBO's Account query needs a positive match).
//
// EXPORTED as the single source of truth for this account's display name: P2-5's
// expense read-back (pnl-sync.getExpenseSummary) EXCLUDES this account from the
// aggregated true-net-P&L so driver pay — which THIS module pushes up into QBO's
// expense section — is never double-counted (TMS is the authority for driver pay).
// One constant, no string duplication.
export const DRIVER_PAY_ACCOUNT_NAME = "Driver Pay";
const DRIVER_PAY_ACCOUNT_TYPE = "Expense";

// QBO fault text can be long; the dead-letter column stores a bounded slice.
const QBO_ERROR_MAX = 500;

/** Bound a QBO fault message for the qboLastError dead-letter column. */
function truncateError(message: string): string {
  return message.length > QBO_ERROR_MAX ? message.slice(0, QBO_ERROR_MAX) : message;
}


// Minimal shapes of the QBO responses we read (same style as invoice-sync).
interface QboQueryResponse<T> {
  QueryResponse: { [key: string]: T[] | number | undefined };
}
interface QboVendor {
  Id: string;
  DisplayName: string;
}
interface QboAccount {
  Id: string;
  Name?: string;
}
interface QboBill {
  Id: string;
  DocNumber?: string;
}

// The driver fields the vendor-resolve + Bill push read (kept minimal).
interface DriverForVendor {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  qboVendorId: string | null;
}


/**
 * Ensure a QBO Vendor exists for this driver and return its Id.
 *
 * Fast path: Driver.qboVendorId already set → return it, NO network (it's a
 * durable mapping, not a cache). Otherwise query QBO for a Vendor whose
 * DisplayName matches the driver's name (adopt an existing one — the accountant
 * may already have created the vendor), else CREATE one flagged Vendor1099:true.
 *
 * The qboVendorId write + audit happen in ONE short withOrg tx AFTER the network
 * call (never during it). Audit action `driver.qbo_vendor_linked`, systemActor
 * "qbo-sync", changes.after carries { qboVendorId, adopted } so an accountant can
 * see whether we adopted an existing vendor or minted a new one.
 */
export async function ensureDriverVendor(orgId: string, driverId: string): Promise<string> {
  const driver = await withOrg(orgId, (tx) =>
    tx.driver.findFirst({
      where: { id: driverId, orgId },
      select: { id: true, name: true, email: true, phone: true, qboVendorId: true },
    })
  );
  if (!driver) throw new Error(`Driver ${driverId} not found in org ${orgId}.`);

  // Durable mapping short-circuit: no network when we already know the vendor.
  if (driver.qboVendorId) return driver.qboVendorId;

  const vendorId = await resolveOrCreateVendor(orgId, driver);
  return vendorId;
}

/** POST a new 1099-flagged Vendor to QBO; returns its Id. */
async function createVendor(
  orgId: string,
  driver: DriverForVendor,
  displayName: string
): Promise<string> {
  const payload: Record<string, unknown> = {
    DisplayName: displayName,
    Vendor1099: true,
    PrintOnCheckName: displayName,
    ...(driver.email ? { PrimaryEmailAddr: { Address: driver.email } } : {}),
    ...(driver.phone ? { PrimaryPhone: { FreeFormNumber: driver.phone } } : {}),
  };
  const created = await qboFetch<{ Vendor: QboVendor }>(orgId, `/vendor`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return created.Vendor.Id;
}

/** Query-or-create the QBO Vendor + persist the mapping + audit (network then tx). */
async function resolveOrCreateVendor(orgId: string, driver: DriverForVendor): Promise<string> {
  // QBO's query language needs single quotes escaped by doubling them (same as
  // invoice-sync's DisplayName query).
  const safe = driver.name.replace(/'/g, "''");
  const query = `select * from Vendor where DisplayName = '${safe}'`;
  const found = await qboFetch<QboQueryResponse<QboVendor>>(
    orgId,
    `/query?query=${encodeURIComponent(query)}`
  );
  const existing = found.QueryResponse?.Vendor as QboVendor[] | undefined;

  let vendorId: string;
  let adopted: boolean;
  let displayName = driver.name;
  if (existing && existing.length > 0) {
    const candidate = existing[0].Id;
    // Adversarial-review F2: two drivers with the SAME legal name must NOT
    // collapse onto one Vendor — that silently merges two people's compensation
    // into one 1099. If ANOTHER driver in this org already owns the matched
    // vendor, mint a new Vendor with a disambiguated DisplayName instead of
    // adopting. (`id: { not: ... }` is C-1-safe here: Driver.id is the
    // non-nullable primary key, so there are no NULLs for `{not:}` to drop.)
    const otherOwner = await withOrg(orgId, (tx) =>
      tx.driver.findFirst({
        // prisma-not-ok: Driver.id is the non-nullable primary key — no NULLs to drop.
        where: { orgId, qboVendorId: candidate, id: { not: driver.id } },
        select: { id: true },
      })
    );
    if (otherOwner) {
      displayName = `${driver.name} (${driver.id.slice(-4)})`;
      vendorId = await createVendor(orgId, driver, displayName);
      adopted = false;
    } else {
      vendorId = candidate;
      adopted = true;
    }
  } else {
    vendorId = await createVendor(orgId, driver, displayName);
    adopted = false;
  }

  // Persist the durable pointer + audit in ONE short tx, AFTER the network call.
  await withOrg(orgId, async (tx) => {
    await tx.driver.update({ where: { id: driver.id }, data: { qboVendorId: vendorId } });
    await logAction(
      systemActor(orgId, "qbo-sync"),
      {
        action: "driver.qbo_vendor_linked",
        entityType: "Driver",
        entityId: driver.id,
        changes: { after: { qboVendorId: vendorId, adopted, displayName } },
        route: "ensureDriverVendor",
      },
      tx
    );
  });

  return vendorId;
}

/**
 * Resolve the QBO expense Account Id that driver-pay Bill lines post against.
 * Mirrors invoice-sync.resolveItemRef exactly: cached per-org in OrgConfig after
 * the first lookup; on a miss, query for an Expense account named "Driver Pay",
 * and if none exists CREATE it, then cache its Id.
 *
 * NO-AUTO-INVALIDATION CONTRACT (identical to resolveItemRef): the cached ref is
 * never re-checked. If the org later deletes/renames that Account in QBO, pushes
 * fail VISIBLY (qboStatus 'Error' + qboLastError + Sentry via captureError) until
 * the `qbo_bill_account_ref` OrgConfig row is cleared, at which point the next
 * push re-resolves. Loud-and-manual beats silently re-querying on every push.
 */
export async function resolveBillAccountRef(orgId: string): Promise<string> {
  const cached = await getOrgConfig(orgId, QBO_BILL_ACCOUNT_REF_KEY);
  if (cached) return cached;

  // Positive-match query: an Expense account carrying our chosen name. The name is
  // a constant (no user input) so no escaping is needed, but keep the doubling
  // convention for consistency in case the constant ever changes.
  const safe = DRIVER_PAY_ACCOUNT_NAME.replace(/'/g, "''");
  const query = `select * from Account where AccountType = '${DRIVER_PAY_ACCOUNT_TYPE}' and Name = '${safe}'`;
  const found = await qboFetch<QboQueryResponse<QboAccount>>(
    orgId,
    `/query?query=${encodeURIComponent(query)}`
  );
  const accounts = found.QueryResponse?.Account as QboAccount[] | undefined;

  let id: string;
  if (accounts && accounts.length > 0) {
    id = accounts[0].Id;
  } else {
    const created = await qboFetch<{ Account: QboAccount }>(orgId, `/account`, {
      method: "POST",
      body: JSON.stringify({ Name: DRIVER_PAY_ACCOUNT_NAME, AccountType: DRIVER_PAY_ACCOUNT_TYPE }),
    });
    id = created.Account.Id;
  }

  // Not a secret — a chart-of-accounts reference, not a token.
  await setOrgConfig(orgId, QBO_BILL_ACCOUNT_REF_KEY, id, false);
  return id;
}

/**
 * Push one finalized Settlement to QBO as a vendor Bill. Org-scoped, idempotent,
 * dormant-safe. On success stores qboBillId + qboStatus='Synced' + qboSyncedAt +
 * clears qboLastError, and audits `settlement.qbo_push`. On any failure captures
 * to Sentry + best-effort marks qboStatus='Error' with the truncated fault text —
 * and never REJECTS: every failure path (including the initial row fetch and the
 * Skipped annotation) resolves to { ok:false }, so the cron loop and the
 * fire-and-forget finalize hook can rely on it without their own try/catch
 * (both keep one anyway, belt-and-suspenders).
 */
export async function pushSettlementBillToQbo(
  orgId: string,
  settlementId: string
): Promise<QboBillPushResult> {
  // Dormant gate: no QBO app creds → do nothing (mirrors every other entry point).
  if (!isQboConfigured()) {
    return { ok: false, skipped: true, message: "QBO not configured — bill push dormant." };
  }

  // Everything from the row fetch onward lives inside the try, so a DB failure
  // anywhere resolves to { ok:false } instead of rejecting (review nit N1).
  try {
    const row = await withOrg(orgId, (tx) =>
      tx.settlement.findFirst({
        where: { id: settlementId, orgId },
        select: {
          id: true,
          driverId: true,
          status: true,
          statementNumber: true,
          payrollId: true,
          periodStart: true,
          periodEnd: true,
          qboBillId: true,
          qboStatus: true,
          ledgerVersion: true,
          openingBalanceCents: true,
          payoutCents: true,
          lines: {
            select: {
              kind: true,
              tripId: true,
              label: true,
              amountCents: true,
              waivedAt: true,
              sourceSnapshot: true,
              trip: {
                select: {
                  tripNumber: true,
                  tripLoads: {
                    where: { removedAt: null },
                    select: {
                      loadId: true,
                      load: { select: { loadNumber: true } },
                    },
                  },
                },
              },
              recurringDeduction: { select: { category: true } },
            },
          },
        },
      })
    );
    if (!row) return { ok: false, message: `Settlement ${settlementId} not found in org.` };

    // Layer 1 idempotency: already pushed.
    if (row.qboBillId) {
      return { ok: true, skipped: true, qboBillId: row.qboBillId, message: "Already pushed to QBO." };
    }

    const lines: BillLine[] = row.lines.map((l) => {
      const frozenRecurring = parseRecurringSourceSnapshot(l.sourceSnapshot);
      const frozenTrip = l.kind === "trip" ? parseTripSettlementSnapshot(l.sourceSnapshot) : null;
      if (l.kind === "trip" && (!frozenTrip || !l.tripId)) {
        throw new Error("Trip earning is missing its frozen QBO reference source");
      }
      const loadNumberById = new Map(
        (l.trip?.tripLoads ?? []).map((membership) => [
          membership.loadId,
          membership.load.loadNumber,
        ])
      );
      const reference = frozenTrip
        ? `Trip ${frozenTrip.tripNumber} [${l.tripId}] · Loads ${frozenTrip.loads
            .map(({ loadId }) => loadNumberById.get(loadId) ?? loadId)
            .join(", ")}`
        : null;
      return {
        kind: l.kind as SettlementLineKind,
        label: l.label,
        amountCents: l.amountCents,
        category: frozenRecurring?.category ?? l.recurringDeduction?.category ?? null,
        waived: l.waivedAt != null,
        reference,
      };
    });
    const payable = row.ledgerVersion === 1 ? row.payoutCents : computePayable(lines);

    // Skipped path: not Finalized/Paid, or non-positive payable (VendorCredit — out
    // of scope). Annotate for visibility; make NO network call. Positive predicate.
    if (!shouldPushBill(row, payable)) {
      // Annotate ONCE: these rows never get a qboBillId, so the cron re-selects
      // them every run — an unconditional write here would churn updatedAt on a
      // finalized money row daily. Re-annotating "Skipped" over "Skipped" is a
      // no-op in meaning, so skip the write entirely.
      if (row.qboStatus !== "Skipped") {
        await withOrg(orgId, (tx) =>
          tx.settlement.update({ where: { id: row.id }, data: { qboStatus: "Skipped" } })
        );
      }
      return {
        ok: false,
        skipped: true,
        message:
          payable <= 0
            ? "Payable is ≤ $0 (driver owes the company) — a VendorCredit, out of scope. Marked Skipped."
            : `Settlement status ${row.status} is not pushable. Marked Skipped.`,
      };
    }

    const settlementBase = {
      id: row.id,
      driverId: row.driverId,
      status: row.status,
      statementNumber: row.statementNumber,
      payrollId: row.payrollId,
      periodStart: row.periodStart,
      periodEnd: row.periodEnd,
    };
    const settlement: BillSettlement = row.ledgerVersion === 1
      ? {
          ...settlementBase,
          ledgerVersion: 1,
          openingBalanceCents: row.openingBalanceCents,
          payoutCents: row.payoutCents,
        }
      : { ...settlementBase, ledgerVersion: null };

    const vendorRef = await ensureDriverVendor(orgId, row.driverId);
    const accountRef = await resolveBillAccountRef(orgId);
    // P2-2: resolve the driver's QBO Class (Plus tier) to tag every Bill line for
    // per-driver P&L. FAIL-SOFT: ensureDriverClass returns null (never throws) on a
    // non-Plus realm or any Class fault, and a null classRef simply omits ClassRef —
    // the Bill still pushes. Bill push must never break over a missing Class.
    const classRef = await ensureDriverClass(orgId, row.driverId);
    const docNumber = billDocNumber(settlement);

    // Layer 2 idempotency (adopt-by-DocNumber): Intuit's requestid dedupe window is
    // bounded (minutes), so a next-day retry of a row whose qboBillId write-back was
    // lost (crash after a successful POST) must FIND and adopt the existing Bill
    // instead of double-paying the driver. Clone of invoice-sync's DocNumber adopt.
    const safeDoc = docNumber.replace(/'/g, "''");
    const dupQuery = `select * from Bill where DocNumber = '${safeDoc}'`;
    const dup = await qboFetch<QboQueryResponse<QboBill>>(
      orgId,
      `/query?query=${encodeURIComponent(dupQuery)}`
    );
    const existingBill = dup.QueryResponse?.Bill as QboBill[] | undefined;
    if (existingBill && existingBill.length > 0) {
      const adoptedId = existingBill[0].Id;
      await writeSynced(orgId, row.id, adoptedId, docNumber);
      return {
        ok: true,
        skipped: true,
        qboBillId: adoptedId,
        message: `Adopted existing QBO Bill (Id ${adoptedId}) for DocNumber ${docNumber} — no new Bill created.`,
      };
    }

    // Pure map (throws MoneyError if the line math disagrees with computePayable).
    // classRef is the fail-soft driver Class (null on non-Plus / fault → no ClassRef).
    const payload = mapSettlementToBill(settlement, lines, vendorRef, accountRef, classRef);

    // Layer 3 idempotency (Intuit requestid): two concurrent POSTs (cron vs the
    // post-finalize hook) with the SAME requestid return the SAME Bill, so the
    // qboBillId write-back is last-writer-wins over identical data. settlementId is
    // a cuid (<50 chars, unique per realm). qboFetch joins with '&' (path has '?').
    const created = await qboFetch<{ Bill: QboBill }>(orgId, `/bill?requestid=${row.id}`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    const qboBillId = created.Bill.Id;

    await writeSynced(orgId, row.id, qboBillId, docNumber);
    return { ok: true, qboBillId, message: `Pushed Bill to QBO (Id ${qboBillId}).` };
  } catch (e) {
    captureError(e, { scope: "qbo.pushBill", extra: { orgId, settlementId } });
    // Best-effort mark Error + persist WHY (truncated) for the dead-letter view.
    // Its own try/catch so this update can't mask the original error.
    // CONDITIONAL on qboBillId still null (stack-review F-B): a concurrent push of
    // the SAME settlement (post-finalize hook vs daily cron) may have SUCCEEDED
    // while this one was failing — an unconditional write here would overwrite
    // that 'Synced' with a stale 'Error' the manual retry can never clear (retry
    // resets attempts, but only a real push success clears qboStatus, and the
    // early-return guard means a row with qboBillId never pushes again). The
    // `qboBillId: null` filter is a positive IS NULL — C-1 safe.
    try {
      const message = e instanceof Error ? e.message : String(e);
      await withOrg(orgId, (tx) =>
        tx.settlement.updateMany({
          where: { id: settlementId, orgId, qboBillId: null },
          data: { qboStatus: "Error", qboLastError: truncateError(message) },
        })
      );
    } catch {
      /* swallow — original error already captured */
    }
    // P2-4: bump the consecutive-failure counter + stamp the backoff so the cron
    // backs off (and dead-letters at QBO_MAX_ATTEMPTS). Best-effort + fail-open
    // (its own try/catch inside), a SEPARATE short tx from the Error annotation —
    // bookkeeping must never mask the push error.
    await recordPushFailure(orgId, "bill", settlementId);
    return { ok: false, message: `QBO Bill push failed for ${settlementId}.` };
  }
}

/**
 * Write the success triad (qboBillId + Synced + syncedAt), clear any prior error,
 * and audit `settlement.qbo_push` in ONE short withOrg tx. Shared by the create
 * and adopt-by-DocNumber success paths.
 *
 * Adversarial-review F1 (void racing an in-flight push): the Synced stamp is
 * CONDITIONAL on the statement still being in the pushable set. A void that
 * committed while our POST was in flight took the settlement row lock first and
 * saw qboBillId=null (no annotation) — an unconditional update here would then
 * overwrite that void with a clean "Synced", hiding a live payable Bill in QBO
 * and letting the reissued statement's Bill double-pay the driver. Positive
 * status predicate (C-1-safe: Settlement.status is non-nullable). When the
 * guarded update matches nothing, we record the Bill pointer + a LOUD Error
 * annotation instead, so the P2-4 dead-letter surface shows exactly which Bill
 * to remove by hand.
 */
async function writeSynced(
  orgId: string,
  settlementId: string,
  qboBillId: string,
  docNumber: string
): Promise<void> {
  await withOrg(orgId, async (tx) => {
    const updated = await tx.settlement.updateMany({
      where: { id: settlementId, orgId, status: { in: ["Finalized", "Paid"] } },
      data: {
        qboBillId,
        qboStatus: "Synced",
        qboSyncedAt: new Date(),
        qboLastError: null, // clear any prior dead-letter text on success
        // P2-4: a success ends the consecutive-failure streak — reset the retry
        // budget so a previously-erroring row leaves the backoff/dead-letter set.
        qboAttempts: 0,
        qboNextAttemptAt: null,
      },
    });
    const orphaned = updated.count === 0;
    if (orphaned) {
      await tx.settlement.update({
        where: { id: settlementId },
        data: {
          qboBillId, // record the pointer so the orphan is findable
          qboStatus: "Error",
          qboLastError: `Bill ${docNumber} (QBO Id ${qboBillId}) was pushed for a statement voided mid-push — remove it in QBO manually.`,
          // The POST succeeded (a real Bill exists in QBO) even though the row
          // left the pushable set — this is NOT a push FAILURE to back off, so
          // clear the retry budget rather than counting it toward dead-lettering.
          qboAttempts: 0,
          qboNextAttemptAt: null,
        },
      });
    }
    await logAction(
      systemActor(orgId, "qbo-sync"),
      {
        action: "settlement.qbo_push",
        entityType: "Settlement",
        entityId: settlementId,
        changes: { after: { qboBillId, docNumber, ...(orphaned ? { orphanedMidVoid: true } : {}) } },
        route: "pushSettlementBillToQbo",
      },
      tx
    );
  });
}
