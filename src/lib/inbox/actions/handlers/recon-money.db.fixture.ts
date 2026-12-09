import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { normalizeRef } from "@/lib/recon-agent/normalize";

/**
 * THE RECON MONEY HARNESS — a REAL matchable world, seeded so the REAL
 * three-signal matcher produces a REAL verdict.
 *
 * WHY IT IS NOT A STUB. The whole safety argument for `recon.book_*` is "the
 * live re-derive re-runs `computeMatchesInTx` and refuses anything it would no
 * longer offer". A test that faked the matcher would prove the handler calls a
 * function; it would prove nothing about whether a paid invoice, a renamed
 * customer or a drifted amount actually stops a booking. So this fixture seeds
 * a Customer, a BILL Load with a `loadNumber`, its `Financials`, and a
 * `PaymentEvidence` whose payer name resolves to that customer and whose
 * reference normalizes to that load number — and every verdict in the tests is
 * the matcher's own.
 *
 * FIXTURE DISCIPLINE (the `executor.db.fixture.ts` precedent): nothing is ever
 * deleted, every id is run-scoped so a crashed run cannot collide with the next,
 * and every statement runs tenant-scoped through `withOrg`.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

/** `withOrg` validates the orgId charset, so the run token stays alphanumeric. */
export const RUN = `inboxr7${process.pid}${Date.now().toString(36)}`;
export const ORG_ID = `org${RUN}`;
export const USER_ID = `user${RUN}`;
export const USER_EMAIL = `owner-${RUN}@jkx.test`;
export const FINGERPRINT = `v1:${"b".repeat(64)}`;
export const NOW = new Date("2026-08-19T12:00:00.000Z");

let seq = 0;
const nextId = (prefix: string) => `${prefix}${RUN}${++seq}`;

export async function openFixture(): Promise<void> {
  await withOrg(ORG_ID, async (tx) => {
    await tx.organization.create({ data: { id: ORG_ID, name: `Inbox R7 ${ORG_ID}` } });
    await tx.user.create({ data: { id: USER_ID, email: USER_EMAIL, name: "Inbox R7 Owner" } });
    await tx.userOrganization.create({
      data: { id: `mem${RUN}`, userId: USER_ID, orgId: ORG_ID, role: "owner", status: "active" },
    });
  });
}

export async function closeFixture(): Promise<void> {
  await prisma.$disconnect();
}

export interface SeededReconWorld {
  itemId: string;
  loadId: string;
  financialsId: string;
  customerId: string;
  evidenceId: string;
  loadNumber: string;
  payerName: string;
  grossCents: number;
  receivedCents: number;
}

export interface SeedReconOptions {
  /** The card class. Drives which action is legal on the item. */
  kind?: string;
  /** Billed, integer cents. */
  grossCents?: number;
  /** What the payer's document says arrived. `null` = the line named no amount
   *  (which can never reach an "exact" match — the matcher's own rule). */
  receivedCents?: number | null;
  /** Broker factoring percentage used by the real matcher fee-tolerance band. */
  quickPayFeePercent?: number | null;
  /** Break the payer signal: the evidence's payer name resolves to nobody. */
  unknownPayer?: boolean;
  /** Break the reference signal. */
  refOverride?: string;
  /** Start the invoice already Paid, so the live re-derive says "already-paid". */
  alreadyPaid?: boolean;
  /** Rows carrying a verbatim source line are re-parseable; rows without one are
   *  the honest `no_source` case. */
  rawExtract?: Record<string, unknown> | null;
  state?: string;
  exposureCents?: number | null;
  exposureBasis?: string;
  /** Intake provenance. `manual-paste` is used only by refusal regressions. */
  evidenceMethod?: string;
  /** Override the archived-original pointer. Undefined creates a real fixture Document for
   * source-backed methods; null exercises the fail-closed provenance boundary. */
  sourceDocumentId?: string | null;
  /** Override the evidence lifecycle state for terminal-state refusal tests. */
  evidenceStatus?: string;
}

export async function seedReconWorld(
  options: SeedReconOptions = {}
): Promise<SeededReconWorld> {
  const grossCents = options.grossCents ?? 125_000;
  const receivedCents = options.receivedCents === undefined ? grossCents : options.receivedCents;
  const kind = options.kind ?? "recon_mark_paid";
  const customerId = nextId("cust");
  const loadId = nextId("load");
  const financialsId = nextId("fin");
  const evidenceId = nextId("ev");
  const itemId = nextId("item");
  const documentId = nextId("doc");
  const evidenceMethod = options.evidenceMethod ?? "email";
  const sourceDocumentId =
    options.sourceDocumentId === undefined
      ? evidenceMethod === "manual-paste"
        ? null
        : documentId
      : options.sourceDocumentId;
  // Digits only: `normalizeRef` strips punctuation and applies payer-family
  // equivalences, and a plain numeric reference exercises the ordinary path.
  const loadNumber = `9${seq}${Date.now().toString().slice(-6)}`;
  const payerName = `Fixture Broker ${seq}`;
  const claimedRef = options.refOverride ?? loadNumber;
  const exposureCents =
    options.exposureCents === undefined ? (receivedCents ?? grossCents) : options.exposureCents;

  await withOrg(ORG_ID, async (tx) => {
    await tx.customer.create({
      data: {
        id: customerId,
        orgId: ORG_ID,
        name: payerName,
        quickPayFeePercent: options.quickPayFeePercent ?? null,
      },
    });
    if (sourceDocumentId !== null) {
      await tx.document.create({
        data: {
          id: sourceDocumentId,
          orgId: ORG_ID,
          key: `documents/${ORG_ID}/inbox-handler-fixture/${sourceDocumentId}.eml`,
          sha256: seq.toString(16).padStart(64, "0"),
          source: "email",
          kind: "evidence",
          mime: "message/rfc822",
        },
      });
    }
    await tx.load.create({
      data: {
        id: loadId,
        orgId: ORG_ID,
        loadNumber,
        status: "Delivered",
        paymentMethod: "BILL",
        origin: "Newark NJ",
        destination: "Dallas TX",
        customerId,
        customerName: payerName,
        vehicleCount: 1,
      },
    });
    await tx.financials.create({
      data: {
        id: financialsId,
        orgId: ORG_ID,
        loadId,
        grossRate: grossCents,
        driverPay: Math.round(grossCents * 0.8),
        netProfit: grossCents - Math.round(grossCents * 0.8),
        invoiceStatus: options.alreadyPaid === true ? "Paid" : "Sent",
        ...(options.alreadyPaid === true
          ? { paidAmountCents: grossCents, paidDate: new Date("2026-08-01T00:00:00.000Z") }
          : {}),
      },
    });
    await tx.paymentEvidence.create({
      data: {
        id: evidenceId,
        orgId: ORG_ID,
        // The intake-time snapshot. Never match authority — the matcher
        // re-resolves the payer from the live namespace on every call.
        customerId: options.unknownPayer === true ? null : customerId,
        payerLabel: options.unknownPayer === true ? `Nobody Ltd ${seq}` : payerName,
        claimedRef,
        normalizedRef: normalizeRef(claimedRef),
        amountCents: receivedCents,
        evidenceDate: new Date("2026-08-18T00:00:00.000Z"),
        method: evidenceMethod,
        sourceDocumentId,
        parsedBy: "adapter:free-text",
        status: options.evidenceStatus ?? "held",
        // A line the REAL free-text adapter recognises: it requires an explicit
        // keyword-id form ("Order <id>") plus a `$` amount — a bare id is too
        // weak and fires on prose (recall fix F3). Seeding a line the adapter
        // would reject would make every re-parse test assert `no_yield` and
        // prove nothing about the re-parse path.
        rawExtract:
          options.rawExtract === undefined
            ? {
                line: `Order ${claimedRef} paid $${((receivedCents ?? 0) / 100).toFixed(2)} on 08/18/2026`,
              }
            : (options.rawExtract as never),
      },
    });
    await tx.inboxItem.create({
      data: {
        id: itemId,
        orgId: ORG_ID,
        threadId: `v1:${ORG_ID}:item:${itemId}`,
        graphKey: "reconGraph",
        graphVersion: "0.0.0-inert",
        sourceType: "payment-evidence",
        sourceId: evidenceId,
        sourceAgent: "recon",
        sourceChannel: "agent",
        kind,
        reasonCode: "seeded",
        entityType: "PaymentEvidence",
        entityId: evidenceId,
        evidenceId,
        financialsId,
        loadId,
        customerId,
        proposedBy: "rule",
        priorityRank: 100,
        priorityAt: NOW,
        sourceFingerprint: FINGERPRINT,
        state: options.state ?? "Open",
        exposureCents,
        exposureBand: exposureCents === null ? 1 : 0,
        exposureBasis:
          options.exposureBasis ?? (exposureCents === null ? "none" : "evidence"),
      },
    });
  });

  return {
    itemId,
    loadId,
    financialsId,
    customerId,
    evidenceId,
    loadNumber,
    payerName,
    grossCents,
    receivedCents: receivedCents ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export function itemRow(itemId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxItem.findFirstOrThrow({ where: { orgId: ORG_ID, id: itemId } })
  );
}

export function financialsRow(id: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.financials.findFirstOrThrow({ where: { orgId: ORG_ID, id } })
  );
}

export function evidenceRow(id: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.paymentEvidence.findFirstOrThrow({ where: { orgId: ORG_ID, id } })
  );
}

export function auditActions(entityId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.auditLog
      .findMany({
        where: { orgId: ORG_ID, entityId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { action: true },
      })
      .then((rows) => rows.map((r) => r.action))
  );
}

export function commandsForItem(itemId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxCommand.findMany({ where: { orgId: ORG_ID, itemId }, orderBy: { createdAt: "asc" } })
  );
}

export function paymentRows(financialsId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.invoicePayment.findMany({
      where: { orgId: ORG_ID, financialsId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        direction: true,
        amountCents: true,
        feeCents: true,
        method: true,
        paymentEvidenceId: true,
        shortPayNotes: true,
        voidedAt: true,
      },
    })
  );
}

export function aliasRow(normalizedKey: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.customerPayerAlias.findFirst({ where: { orgId: ORG_ID, normalizedKey } })
  );
}

/** Pay the invoice out from under a claimed card — the drift every booking's
 *  live re-derive exists to catch. */
export function payInvoiceBehindTheCard(financialsId: string, amountCents: number) {
  return withOrg(ORG_ID, async (tx) => {
    // This helper models another authorized payment writer winning the race.
    // Mark only this transaction so the post-activation rollback fence remains
    // fully enforced for every unmarked legacy mutation in production.
    await tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
    return tx.financials.updateMany({
      where: { orgId: ORG_ID, id: financialsId },
      data: { invoiceStatus: "Paid", paidAmountCents: amountCents, paidDate: NOW },
    });
  });
}

export async function setAppConfig(key: string, value: string): Promise<void> {
  await prisma.appConfig.upsert({
    where: { key },
    update: { value },
    create: { key, value, isSecret: false },
  });
}

export async function clearAppConfig(key: string): Promise<void> {
  await prisma.appConfig.deleteMany({ where: { key } });
}
