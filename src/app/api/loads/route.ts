import { assertInvoiceNotVoided } from "@/lib/invoice-void-cutover";
import { isDriverCollectionMethod } from "@/lib/collection-method";
import { assertCollectionInstructionsEditableTx } from "@/lib/loads/collection-instructions";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { calculateDueDate, resolveDueDatePatch } from "@/lib/date-utils";
import { applyDeliveredPatch, DELIVERED_DELAY_CLEAR } from "@/lib/load-status";
import { settle, settleManual, toCents } from "@/lib/money";
import { parseOr400, loadUpdateSchema } from "@/lib/validation";
import { isBilled, BILLED_UNPAID_INVOICE_STATUSES } from "@/lib/invoice-status";
import { claimPaymentReference } from "@/lib/financials/claim-payment-reference";
import { requireRole } from "@/lib/require-role";
import { logAction } from "@/lib/audit";
import { auditLoadUpdateTx } from "@/lib/loads/update-audit";
import { withOrg } from "@/lib/with-org";
import { resolveCustomerId } from "@/lib/customer";
import { decideSettledLoadEdit } from "@/lib/load-settlement-guard";
import { readSettledLoadStateTx } from "@/lib/load-settlement-status-server";
import { loadOriginDestinationChanged } from "@/lib/geocode-load";
import {
  assertContiguousBoardPositionPlan,
  assertExpectedBoardState,
  lockBoardMoveRows,
  writeBoardPositions,
} from "@/lib/load-board-order-server";
import { DELETE, GET, POST, syncLegacyLoadAggregateTx } from "@/lib/loads/route-handlers";
import { sharedOrderMutationBlocked } from "@/lib/p6/load-update-guard";
import {
  assertSuccessfulLoadUpdate,
  loadUpdateExceptionResponse,
  loadUpdateRejectionResponse,
} from "@/lib/loads/update-response";
import { buildCleanUpdateData, normalizeFkClears } from "@/lib/loads/update-patch";
import {
  guardLoadWorkflowReassignment,
  reconcileAssignedWorkflow,
} from "@/lib/mobile/load-assignment-server";
import { loadEquipmentSnapshot } from "@/lib/driver-equipment";
import { scheduleLoadUpdateCompletion } from "@/lib/loads/update-completion";
import {
  lockAndReadLoadUpdateTx,
  readLoadUpdateRowTx,
  type LoadUpdateRow,
} from "@/lib/loads/update-lock";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import {
  applyLoadPaymentTransitionTx,
  lockAndAssertLoadPaymentStateTx,
  lockAndPrepareLoadRepriceTx,
  resolveLoadPaymentIntent,
} from "@/lib/loads/update-payment";
import { recomputePaidTx } from "@/lib/payments/recompute-paid";
import { validLoadSchedule, LOAD_SCHEDULE_ERROR } from "@/lib/load-schedule";
export { DELETE, GET, POST };
export async function PUT(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = parseOr400(loadUpdateSchema, await request.json());
    if (body instanceof NextResponse) return body;
    const { id, financials, boardPositions, expectedBoardState, ...updateData } = body;
    if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });
    const cleared = normalizeFkClears(updateData);
    const driverCleared = cleared.driverId;
    // The governed update + audit share one withOrg transaction.
    let prevDriverId: string | null = null;
    // MapLibre prerequisite: re-geocode only when this PUT actually changes
    // origin/destination/originAddress/destinationAddress text (loadOriginDestinationChanged
    // below) — an unrelated edit (status, money, driver...) must not re-spend
    // a Nominatim round trip on unchanged addresses.
    let originDestinationChanged = false;
    const updatedLoad = await withOrg(org.orgId, async (tx) => {
      await takeLoadOwnerLock(tx, org.orgId, id);
      const activeTripOwner = await readActiveTripOwner(tx, org.orgId, id);
      if (activeTripOwner && (driverCleared || updateData.driverId || financials?.driverPay != null))
        return { loadTripOwned: activeTripOwner } as const;
    const boardTarget = {
      id,
      ...(Object.prototype.hasOwnProperty.call(updateData, "driverId")
        ? { driverId: updateData.driverId ?? null }
        : {}),
      ...(Object.prototype.hasOwnProperty.call(updateData, "pickupDate")
        ? { pickupDay: updateData.pickupDate ?? null }
        : {}),
    };
    const lockedBoardRows = boardPositions
      ? await lockBoardMoveRows(tx, org.orgId, expectedBoardState ?? [], boardTarget)
      : null;
    if (lockedBoardRows) {
      assertExpectedBoardState(lockedBoardRows, expectedBoardState ?? []);
      assertContiguousBoardPositionPlan(
        boardPositions ?? [],
        expectedBoardState ?? [],
        boardTarget
      );
    }
    // Every assignment-capable writer shares Driver -> Order -> Load. Board
    // moves acquire that prefix inside lockBoardMoveRows for every affected
    // cell; ordinary edits discover without locks, lock, then re-read here.
    let currentLoad: LoadUpdateRow | null;
    if (lockedBoardRows) {
      currentLoad = await readLoadUpdateRowTx(tx, org.orgId, id);
    } else {
      const locked = await lockAndReadLoadUpdateTx({
        tx,
        orgId: org.orgId,
        loadId: id,
        requestedDriverId: updateData.driverId,
        driverCleared,
      });
      if (locked.kind === "not-found") return null;
      if (locked.kind === "assignment-changed") {
        return { assignmentChangedDuringLock: true } as const;
      }
      currentLoad = locked.load;
    }
    if (!currentLoad) return null;
    if ((updateData.pickupDate !== undefined || updateData.deliveryDate !== undefined) && !validLoadSchedule(
      updateData.pickupDate === undefined ? currentLoad.pickupDate : updateData.pickupDate,
      updateData.deliveryDate === undefined ? currentLoad.deliveryDate : updateData.deliveryDate,
    )) return { invalidSchedule: LOAD_SCHEDULE_ERROR } as const;
    await assertCollectionInstructionsEditableTx(tx, org.orgId, currentLoad, updateData, financials?.grossRate != null && toCents(financials.grossRate) !== currentLoad.financials?.grossRate);
    prevDriverId = currentLoad.driverId;
    // Nulls are projected to undefined (= "not part of this patch"): this
    // handler strips null values before persisting (cleanUpdateData below), so
    // an explicit-null "clear" never reaches the row — counting it as a change
    // would spend a Nominatim round trip on text that did not move (review F6).
    originDestinationChanged = loadOriginDestinationChanged(
      {
        origin: currentLoad.origin,
        destination: currentLoad.destination,
        originAddress: currentLoad.originAddress,
        destinationAddress: currentLoad.destinationAddress,
      },
      {
        origin: updateData.origin ?? undefined,
        destination: updateData.destination ?? undefined,
        originAddress: updateData.originAddress ?? undefined,
        destinationAddress: updateData.destinationAddress ?? undefined,
      }
    );

    // Settled payroll blocks any edit that changes the driver-pay outcome. The
    // finalized stamp plus a defensive line census close the server-side race.
    const settledState = await readSettledLoadStateTx(
      tx,
      org.orgId,
      id,
      currentLoad.settledOnSettlementId
    );
    const driverIdChanges =
      driverCleared
        ? !!currentLoad.driverId
        : updateData.driverId != null && updateData.driverId !== currentLoad.driverId;
    const nextDriverId = driverIdChanges
      ? (driverCleared ? null : updateData.driverId ?? null)
      : currentLoad.driverId;
    const workflowAssignment = await guardLoadWorkflowReassignment({
      actor: org,
      currentDriverId: currentLoad.driverId,
      nextDriverId,
      workflow: currentLoad.driverWorkflow,
      loadId: id,
      route: `${request.method} /api/loads`,
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent") ?? undefined,
      tx,
    });
    if (!workflowAssignment.allowed) {
      return { workflowAssignmentBlocked: workflowAssignment.reason } as const;
    }
    if (sharedOrderMutationBlocked({
      loadCount: currentLoad.order?._count.loads ?? 0,
      driverIdChanges,
      financialsPresent: financials != null,
      updateData,
    })) return { p6SplitMoneyBlocked: true } as const;
    const settledDecision = decideSettledLoadEdit(
      settledState,
      {
        driverId: driverIdChanges
          ? (driverCleared ? null : updateData.driverId)
          : undefined,
        financials: financials ?? undefined,
      }
    );
    if (settledDecision.blocked) {
      // Audit the REJECTED attempt too (adversarial-review N2): a blocked
      // money edit on settled payroll is exactly the event an accountant
      // wants to see tried — same fail-open logAction contract as the
      // successful-update log below, same tx.
      await logAction(org, {
        action: "load.update.blocked_settled",
        entityType: "Load",
        entityId: id,
        changes: { attempted: { driverIdChanged: driverIdChanges, financialKeys: Object.keys(financials ?? {}) } },
        route: `${request.method} /api/loads`,
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { settledBlock: settledDecision.message };
    }

    // Due date is TRI-STATE: string=set, null/""=clear, absent=unchanged.
    // resolveDueDatePatch spells all three for the Prisma write below.
    const incomingDueDate = financials?.dueDate;

    // The → Delivered side-effects (auto due-date + deliveryDate stamp-once) are
    // computed by the SHARED applyDeliveredPatch (src/lib/load-status.ts) so the
    // Driver TMA's "Mark delivered" and this web edit can never drift on the
    // rules. An explicit deliveryDate in the body wins over the now()-stamp
    // (P-DASH.0); an incoming dueDate wins over the auto-calc (below via
    // resolveDueDatePatch). Behavior is unchanged from the prior inline block
    // (load-status.test.ts pins the parity).
    const deliveredPatch = applyDeliveredPatch(
      currentLoad,
      currentLoad.financials ?? null,
      {
        nextStatus: updateData.status ?? undefined,
        nextPaymentTerms: updateData.paymentTerms ?? undefined,
        explicitDeliveryDate: updateData.deliveryDate == null ? null : new Date(updateData.deliveryDate),
        hasIncomingDueDate: !!incomingDueDate,
      }
    );
    // OWNER RULE (locked): the effective payment method for this PUT — the incoming
    // value if the caller is changing it, else the stored one. A COD load collects
    // cash at delivery and is off the AR books, so NO due date may be DERIVED for
    // it: neither the → Delivered auto-calc here nor the becomingBilled fallback
    // below. An explicit incoming dueDate still wins (resolveDueDatePatch) — an
    // operator can hand-set one — but nothing is auto-seeded on a cash load.
    const effectiveMethodCod =
      isDriverCollectionMethod(updateData.paymentMethod ?? currentLoad.paymentMethod);

    // OWNER RULE (locked) — cross-field status guard (adversarial FIX A, C-2): a
    // COD load may only ever hold invoiceStatus "Pending" or "Paid" — billed-unpaid
    // (Invoiced|Sent|Overdue) means "a receivable is being chased", a contradiction
    // for cash collected at delivery, and the class behind the AR/QBO leak majors
    // (every downstream consumer keys on those statuses). Two rejections, both tx
    // transaction sentinels mapped to 400s after the transaction:
    //  1. setting a billed-unpaid status while the EFFECTIVE method is COD
    //     (covers both "status write on a COD row" and "method:COD + status:Sent
    //     in one PUT");
    //  2. flipping the method to COD while the row's EFFECTIVE status is
    //     billed-unpaid — the operator must clear/settle the invoice status first
    //     (its receivable is mid-chase: number allocated, possibly QBO-pushed).
    // With this guard a COD row can never re-enter the chaseable set, so it also
    // never gains invoicedAt/sentAt stamps going forward (see the stamp guard
    // below for the Paid edge).
    const incomingInvoiceStatus = financials?.invoiceStatus;
    assertInvoiceNotVoided(currentLoad, incomingInvoiceStatus);
    const billedUnpaid = (s: string | null | undefined): boolean =>
      s != null && (BILLED_UNPAID_INVOICE_STATUSES as readonly string[]).includes(s);
    if (effectiveMethodCod && billedUnpaid(incomingInvoiceStatus)) {
      return { codBilledStatusBlocked: true } as const;
    }
    if (
      isDriverCollectionMethod(updateData.paymentMethod) &&
      billedUnpaid(incomingInvoiceStatus ?? currentLoad.financials?.invoiceStatus)
    ) {
      return { codFlipBlocked: true } as const;
    }

    // COD has no derived due date; its delivery timestamp is retained.
    const autoDueDate = effectiveMethodCod ? undefined : deliveredPatch.autoDueDate;
    const stampDeliveryDate = deliveredPatch.stampDeliveryDate;

    // Incoming money is dollars; stored money is cents. Partial patches preserve
    // each omitted money field, so editing gross cannot silently zero driver pay.
    const grossCents = financials?.grossRate != null
      ? toCents(financials.grossRate)
      : (currentLoad.financials?.grossRate ?? 0);
    const explicitDriverPayCents = financials?.driverPay != null
      ? toCents(financials.driverPay)
      : (currentLoad.financials?.driverPay ?? 0);

    // A driver margin (company-cut) drives the split; else honor explicit pay.
    // An explicit clear (driverCleared) re-derives with NO driver — falling back to
    // currentLoad.driverId here would keep the just-removed driver's margin on the
    // split. A driver-only change uses the new id; otherwise keep the current driver.
    const driverId = driverCleared ? null : (updateData.driverId || currentLoad.driverId);
    let driver = null;
    if (driverId) {
      // Scope the driver to this org so a margin from another tenant's driver
      // can't drive this load's settlement.
      driver = await tx.driver.findFirst({
        where: { id: driverId, orgId: org.orgId, status: "Active" },
      });
    }
    if (updateData.driverId && !driver) return { driverNotFound: true } as const;

    const { grossRate, driverPay, netProfit } =
      driver && driver.marginPercent > 0
        ? settle(grossCents, driver.marginPercent)
        : settleManual(grossCents, explicitDriverPayCents);

    // Did this PUT reassign the driver? A driver-only change (no `financials` in
    // the body) still re-derives the split above with the NEW driver's margin —
    // an Owner Operator (keeps 10%) vs a Company Driver (keeps 70%) settle the
    // same gross differently. The financials write below must fire in that case
    // too, or the recomputed split is silently discarded and the ledger keeps the
    // old proportion. We only persist a driver-driven recompute when the load
    // already HAS a financials row (gross is known); reassigning a driver on a
    // load with no money yet must not create a junk 0/0/0 row.
    // A clear (driverCleared) is a driver change too — it drops the old driver's
    // margin, so the split must re-derive (to settleManual / 0 pay) and persist, or
    // the ledger keeps the removed driver's proportion. Treat clear-or-reassign as a
    // change; a clear only had a driver to remove if currentLoad.driverId was set.
    const driverChanged =
      (driverCleared && !!currentLoad.driverId) ||
      (updateData.driverId != null && updateData.driverId !== currentLoad.driverId);
    const recomputeForDriver = driverChanged && !!currentLoad.financials;

    // Never spread the incoming financials into the write: its money keys are
    // raw DOLLAR values that would overwrite the canonical cents below, and its
    // schema (financialsInput) has exactly four keys — grossRate/driverPay
    // (re-derived above), dueDate (calculatedDueDate below), and invoiceStatus,
    // the ONE field we pass through. It may arrive null → coalesce to undefined
    // so Prisma (which rejects null on a non-nullable String) is happy.
    const invoiceStatus = financials?.invoiceStatus;
    // P-DASH.0: stamp sentAt EXACTLY ONCE, when this PUT flips invoiceStatus to
    // "Sent" and the row wasn't already Sent (and has no prior stamp). Re-saving a
    // Sent invoice must NOT reset the clock — that would corrupt Billing-Lag. The
    // sibling invoicedAt stamp lives at the atomic claim in invoice.ts (the only
    // place a fresh invoice number is allocated). Both are append-once timestamps.
    const becomingSent =
      invoiceStatus === "Sent" &&
      currentLoad.financials?.invoiceStatus !== "Sent" &&
      !currentLoad.financials?.sentAt;
    // Stamp invoicedAt append-once on the FIRST transition into any billed
    // state THROUGH THIS HANDLER. The atomic claim in invoice.ts remains the
    // stamper for the numbered-invoice path, but prod flips loads
    // Pending → Sent/Paid directly here without ever minting a number — that
    // path left invoicedAt NULL forever and Billing-Lag/DSO empty. No overwrite
    // risk from invoice.ts: its claim predicate (invoiceStatus notIn billed)
    // can't match a row this stamp already moved into a billed state.
    const becomingBilled =
      isBilled(null, invoiceStatus) &&
      !isBilled(currentLoad.financials?.invoiceNumber, currentLoad.financials?.invoiceStatus) &&
      !currentLoad.financials?.invoicedAt;
    const paymentIntent = resolveLoadPaymentIntent({
      role: org.role,
      requestedInvoiceStatus: invoiceStatus,
      currentInvoiceStatus: currentLoad.financials?.invoiceStatus,
      paidAmountDollars: financials?.paidAmountCents,
      incomingPaymentReference: financials?.paymentReference,
      currentPaymentReference: currentLoad.financials?.paymentReference,
      paymentVoidReason: financials?.paymentVoidReason,
    });
    if (!paymentIntent.ok) return paymentIntent.rejection;
    const { becomingPaid, leavingPaid, paidStateMutation } = paymentIntent;
    const grossRateChanged = currentLoad.financials != null &&
      grossRate !== currentLoad.financials.grossRate;
    let recomputeAfterGrossEdit = false;

    // The intent above comes from the load snapshot. A canonical payment or
    // reversal can commit after that read but before this transaction reaches
    // Financials. Lock and compare before any write so stale PUTs cannot post a
    // second receipt, resurrect a reversal, or partially commit sibling edits.
    if (paidStateMutation && currentLoad.financials) {
      await lockAndAssertLoadPaymentStateTx(
        tx,
        org.orgId,
        currentLoad.financials,
      );
      // A reference-only edit can share a gross change without posting or
      // reversing a row, so it still needs an explicit balance recompute.
      recomputeAfterGrossEdit = grossRateChanged && !becomingPaid && !leavingPaid;
    } else if (grossRateChanged && currentLoad.financials) {
      recomputeAfterGrossEdit = await lockAndPrepareLoadRepriceTx(
        tx,
        org.orgId,
        currentLoad.financials,
        org.role,
      );
    }

    // The dueDate this write resolves to: an explicit set/clear from the caller, or
    // the → Delivered auto-calc (autoDueDate) — undefined = leave unchanged.
    const resolvedDueDate = resolveDueDatePatch(incomingDueDate, autoDueDate);
    // AR-agent substrate: an invoice the AR agent will CHASE must have a dueDate to
    // age against. Prod flips loads Pending → Sent/Paid directly here WITHOUT ever
    // marking them Delivered (so applyDeliveredPatch's autoDueDate never fired) and
    // WITHOUT ever calling createInvoice (which sets a dueDate) — those rows became
    // billed with dueDate NULL, un-ageable. When THIS PUT moves a row into a billed
    // state (becomingBilled) and it would still end up with NO dueDate — no explicit
    // date from the caller, no auto-calc, and no dueDate already stored — derive one
    // from the load's payment terms via calculateDueDate (the ONE terms→due-date
    // authority, same call createInvoice makes), anchored at now. `undefined` from
    // resolveDueDatePatch = "leave unchanged"; a caller's explicit null (clear) or a
    // real incoming date both suppress this fallback (they win). Only fills the gap.
    // OWNER RULE (locked): the becomingBilled dueDate fallback is BILL-only (see
    // effectiveMethodCod above) — a COD load moved into a billed state still gets
    // NO derived due date. An explicit incoming dueDate still wins via
    // resolvedDueDate; only the auto-derive is suppressed.
    //
    // Adversarial FIX C — the COD→BILL flip. INVARIANT: a billed-unpaid BILL row
    // must never sit with NULL dueDate — the Overdue cron's `dueDate < today`
    // never matches NULL and the AR agent's proposer returns null on a null
    // dueDate, so such a receivable would be INVISIBLE to the whole collection
    // machine. When this PUT flips the method COD→BILL while the row's effective
    // invoiceStatus is billed-unpaid (legacy/edge data — FIX A blocks creating
    // that shape going forward) and no dueDate exists or arrives, derive one via
    // the SAME terms fallback becomingBilled uses. becomingBilled itself is false
    // here whenever the row is ALREADY billed (isBilled(current) true), which is
    // exactly the flip case — hence the separate trigger. An explicit incoming
    // dueDate (resolvedDueDate) still wins; flipDueDate only fills the NULL gap.
    const methodFlipToBill =
      updateData.paymentMethod === "BILL" && isDriverCollectionMethod(currentLoad.paymentMethod);
    const flipDueDate: Date | undefined =
      methodFlipToBill &&
      billedUnpaid(incomingInvoiceStatus ?? currentLoad.financials?.invoiceStatus) &&
      resolvedDueDate === undefined &&
      !currentLoad.financials?.dueDate
        ? calculateDueDate(new Date(), (updateData.paymentTerms ?? currentLoad.paymentTerms) ?? "net 30")
        : undefined;
    const billedDueDate: Date | null | undefined =
      !effectiveMethodCod &&
      becomingBilled &&
      resolvedDueDate === undefined &&
      !currentLoad.financials?.dueDate
        ? calculateDueDate(new Date(), (updateData.paymentTerms ?? currentLoad.paymentTerms) ?? "net 30")
        : (flipDueDate ?? resolvedDueDate);

    const financialsCommon = {
      ...(invoiceStatus != null && !becomingPaid ? { invoiceStatus } : {}),
      // The nested update applies the requested non-Paid status before the
      // canonical reversal runs. Clear the old Paid timestamp in the same
      // write; otherwise recompute sees an already-Sent row and cannot detect
      // the Paid -> open transition that owns this cleanup.
      ...(leavingPaid ? { paidDate: null } : {}),
      // OWNER RULE (adversarial FIX A): invoicedAt never stamps for COD — a COD
      // load is never invoiced. BILL stamps its first billed transition even
      // when that transition is → Paid; the ledger still owns status/paidDate.
      ...(becomingBilled && !effectiveMethodCod ? { invoicedAt: new Date() } : {}),
      ...(becomingSent ? { sentAt: new Date() } : {}),
      grossRate,
      driverPay,
      netProfit,
      dueDate: billedDueDate,
    };
    // The upsert `create` branch needs orgId (a new Financials row); the `update`
    // branch must NOT carry it (orgId is fixed at creation).
    const financialsCreate = {
      ...financialsCommon,
      // A first Financials row requested directly as Paid must still begin in
      // a postable non-Paid lifecycle state. postPayment owns the Paid cache
      // transition; starting BILL at Pending with invoicedAt set would look
      // exactly like a reverted/sealed invoice under its canonical lock.
      ...(becomingPaid
        ? { invoiceStatus: effectiveMethodCod ? "Pending" : "Invoiced" }
        : {}),
      orgId: org.orgId,
    };

    // Null-drop, explicit-clear re-inject, miles provenance and date coercion —
    // all four steps and the reason their order is load-bearing live in
    // lib/loads/update-patch.ts, where they are unit-tested without a database.
    const cleanUpdateData = buildCleanUpdateData(updateData, cleared);
    if (driverChanged) {
      // The profile owns equipment. These are immutable server-derived
      // snapshots for history, never values accepted from this load request.
      Object.assign(cleanUpdateData, loadEquipmentSnapshot(driver));
    }

    // P2: if the broker name changed on this PUT, re-resolve the Customer FK so
    // customerId tracks customerName. (No-op when customerName isn't in the body.)
    // S2: PUT is NOT gated on Blocked status — editing a load onto a blocked broker
    // is deferred by owner decision (creation-only hard block). We only track the FK.
    // Phase 1a delivery gap: pass along brokerEmail too, if this PUT carries one —
    // same fill-only-if-empty/never-overwrite rule as create. brokerEmail is a
    // Customer field, not a Load column — it must NEVER reach the tx.load.update
    // below (Prisma would reject an unknown field), so it's consumed here and
    // deleted from cleanUpdateData regardless of whether customerName was sent.
    if (typeof cleanUpdateData.customerName === "string") {
      const broker = await resolveCustomerId(org.orgId, cleanUpdateData.customerName, tx, updateData.brokerEmail);
      cleanUpdateData.customerId = broker?.id ?? null;
    }
    delete cleanUpdateData.brokerEmail;

    // Stable row-lock order prevents concurrent drags from deadlocking when
    // they start on different cards in the same cell.
    if (boardPositions) {
      await tx.$queryRaw`SELECT set_config('app.dispatch_board_move', 'on', true)`;
      await writeBoardPositions(tx, org.orgId, boardPositions);
    }

    // Ownership already verified via currentLoad (findFirst scoped to org), so
    // updating by id alone here is safe — an out-of-org id 404'd above. RLS is
    // the DB-level backstop on this bare-id update.
    const updated = await tx.load.update({
      where: { id },
      data: {
        ...cleanUpdateData,
        ...(stampDeliveryDate ? { deliveryDate: new Date() } : {}),
        ...(updateData.status === "Delivered" ? DELIVERED_DELAY_CLEAR : {}),
        // Adversarial FIX C: flipDueDate rides the SAME fallback branch as
        // autoDueDate — a method-only PUT ({ id, paymentMethod: "BILL" }) carries
        // no `financials` key, so without this branch the derived due date would
        // silently never persist and the flipped receivable would stay invisible
        // to the cron/agent (NULL dueDate). The two can't both be set for the
        // same meaning (flipDueDate needs an EXISTING billed-unpaid financials
        // row; autoDueDate fires on → Delivered) — when both fire in one PUT they
        // derive the identical now+terms value, so the ?? order is cosmetic.
        financials: (financials || recomputeForDriver) ? {
          upsert: {
            create: financialsCreate,
            update: financialsCommon,
          }
        } : ((autoDueDate ?? flipDueDate) ? {
          upsert: {
            create: {
              orgId: org.orgId,
              grossRate: 0,
              driverPay: 0,
              netProfit: 0,
              dueDate: autoDueDate ?? flipDueDate,
            },
            update: {
              dueDate: autoDueDate ?? flipDueDate,
            }
          }
        } : undefined),
      },
      include: { financials: true },
    });

    await reconcileAssignedWorkflow({
      tx,
      orgId: org.orgId,
      loadId: id,
      workflow: currentLoad.driverWorkflow,
      nextDriverId: updated.driverId,
      shouldReconcile:
        driverIdChanges && workflowAssignment.reconcileAssignedWorkflow,
    });

    const paymentReference = paymentIntent.paymentReferencePatch;
    if (paymentReference && updated.financials && !becomingPaid) {
      updated.financials.paymentReference = await claimPaymentReference(
        tx, org.orgId, updated.financials.id, paymentReference
      );
    }

    if ((becomingPaid || leavingPaid) && updated.financials) {
      updated.financials = await applyLoadPaymentTransitionTx(tx, org.orgId, org, {
        requestId: `load-put:${randomUUID()}`,
        financialsId: updated.financials.id,
        intent: paymentIntent,
        method: effectiveMethodCod ? "cod" : "unknown",
      });
    }

    if (recomputeAfterGrossEdit && updated.financials) {
      await recomputePaidTx(tx, org.orgId, updated.financials.id);
      updated.financials = await tx.financials.findFirstOrThrow({
        where: { id: updated.financials.id, orgId: org.orgId },
      });
    }

    if (boardPositions) {
      const activePosition = boardPositions.find((item) => item.id === id);
      if (activePosition) updated.boardPosition = activePosition.position;
    }
    await syncLegacyLoadAggregateTx(tx, org.orgId, updated.id);
    // D2 money-edit audit (extracted to lib/loads/update-audit.ts for the LOC
    // ratchet): minimal {before,after} of only the changed money fields, same tx.
    await auditLoadUpdateTx(tx, org, {
      loadId: id,
      currentLoad,
      updated,
      boardPositions,
      expectedBoardState,
      route: `${request.method} /api/loads`,
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent") ?? undefined,
    });

      return updated;
    });

    const rejection = loadUpdateRejectionResponse(updatedLoad);
    if (rejection) return rejection;
    assertSuccessfulLoadUpdate(updatedLoad);
    scheduleLoadUpdateCompletion({
      orgId: org.orgId,
      previousDriverId: prevDriverId,
      load: updatedLoad,
      laneChanged: originDestinationChanged,
    });
    return NextResponse.json(updatedLoad);
  } catch (error) {
    return loadUpdateExceptionResponse(error, request.method);
  }
}
export { PUT as PATCH };
