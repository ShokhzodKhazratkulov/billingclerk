import { withOrg } from "@/lib/with-org";
import { FINGERPRINT, NOW, ORG_ID, USER_EMAIL, USER_ID } from "./recon-money.db.fixture";
import { ACTION_SEND_DUNNING, type DunningPayload } from "@/lib/ar-agent/dunning-payload";

/**
 * A REAL, SENDABLE dunning world: a Gmail connection, a live
 * `ArSendAuthorization`, a broker with a human-confirmed email, an overdue BILL
 * invoice, and an `InboxItem` carrying the draft in `proposedArgs`.
 *
 * WHY THE AUTHORIZATION IS SEEDED RATHER THAN STUBBED: `evaluateArSendEligibility`
 * is a real gate with five independent refusals (no authorization, disabled or
 * revoked, the authorizing human's membership revoked, their role insufficient,
 * the connection inactive, the per-inbox grant withdrawn). Stubbing it would
 * make every send test pass through a door nobody opened, and the gate is a
 * customer-facing one — it is what stops an email going out under a grant that
 * was withdrawn this morning.
 *
 * Run-scoped ids, nothing deleted, everything through `withOrg`.
 */

let seq = 0;
const nextId = (prefix: string) => `${prefix}dun${process.pid}${Date.now().toString(36)}${++seq}`;

export interface SeededDunningWorld {
  itemId: string;
  customerId: string;
  loadId: string;
  financialsId: string;
  connectionId: string;
  toEmail: string;
  grossCents: number;
}

export interface SeedDunningOptions {
  grossCents?: number;
  /** Turn the standing authorization off — the "our grant lapsed" refusal. */
  authorizationEnabled?: boolean;
  /** An address scraped off a document, which may never be dunned. */
  parsedEmail?: boolean;
  /** Pay the invoice, so the covered set is no longer chaseable. */
  paid?: boolean;
  /** Keep the invoice open but seed a measured partial receipt. */
  paidAmountCents?: number;
  /** Quote a gross the ledger does not hold — the draft-vs-ledger drift guard. */
  draftGrossOverrideCents?: number;
  state?: string;
}

export async function seedDunningWorld(
  options: SeedDunningOptions = {}
): Promise<SeededDunningWorld> {
  const grossCents = options.grossCents ?? 240_000;
  const customerId = nextId("cust");
  const loadId = nextId("load");
  const financialsId = nextId("fin");
  const connectionId = nextId("conn");
  const itemId = nextId("item");
  const toEmail = `ap-${seq}@broker.test`;
  const brokerName = `Dunning Broker ${seq}`;
  const loadNumber = `D${seq}${Date.now().toString().slice(-6)}`;
  const paidAmountCents = options.paid === true
    ? grossCents
    : options.paidAmountCents ?? null;
  const draftCents = options.draftGrossOverrideCents
    ?? (paidAmountCents === null ? grossCents : grossCents - paidAmountCents);

  await withOrg(ORG_ID, async (tx) => {
    await tx.gmailConnection.create({
      data: {
        id: connectionId,
        orgId: ORG_ID,
        googleAccountId: `google-${connectionId}`,
        // GLOBALLY unique, not merely org-unique: a database trigger derives
        // `GmailPushRoute.emailRoutingHash` from this address, and that table's
        // primary key is deliberately CROSS-TENANT (it is the push-routing
        // lookup). A per-org-unique fixture address collides with the previous
        // run's, which is a fixture bug that reads as a product bug.
        emailAddress: `billing-${connectionId}@jkx.test`,
        scopes: "https://www.googleapis.com/auth/gmail.send",
        connectedByUserId: USER_ID,
        status: "Active",
        // "Everyone" so `canUseGmailConnection` needs no per-user grant row —
        // the grant path has its own coverage in the Gmail suite.
        accessMode: "Everyone",
      },
    });
    // ONE PER ORG — `ArSendAuthorization_org_key` is a hand-written unique, and
    // `evaluateArSendEligibility` reads it with `findFirst({ where: { orgId } })`.
    // So each seeded world RE-POINTS the org's single standing authorization at
    // its own connection rather than creating a second one, which is exactly how
    // the real settings surface behaves (and is why the send path re-checks the
    // `settingsVersion` pin at all).
    const existing = await tx.arSendAuthorization.findFirst({
      where: { orgId: ORG_ID },
      select: { id: true },
    });
    const authorization = {
      gmailConnectionId: connectionId,
      enabled: options.authorizationEnabled !== false,
      authorizedByUserId: USER_ID,
      authorizedByEmail: USER_EMAIL,
      authorizedByRole: "owner",
      authorizedAt: new Date("2026-08-01T00:00:00.000Z"),
      settingsVersion: 3,
    };
    if (existing === null) {
      await tx.arSendAuthorization.create({ data: { orgId: ORG_ID, ...authorization } });
    } else {
      await tx.arSendAuthorization.updateMany({
        where: { orgId: ORG_ID, id: existing.id },
        data: authorization,
      });
    }
    await tx.customer.create({
      data: {
        id: customerId,
        orgId: ORG_ID,
        name: brokerName,
        email: toEmail,
        // NULL/"manual" = human-entered and trusted; "parsed" = scraped and
        // refused by the send path.
        emailSource: options.parsedEmail === true ? "parsed" : "manual",
      },
    });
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
        customerName: brokerName,
        vehicleCount: 1,
      },
    });
    // The paid-behind-draft refusal needs a legacy paid snapshot with no ACC-1
    // posting. Make that exceptional fixture state explicit after activation.
    if (paidAmountCents !== null) {
      await tx.$executeRawUnsafe("SET LOCAL app.acc1_reconcile = 'on'");
    }
    await tx.financials.create({
      data: {
        id: financialsId,
        orgId: ORG_ID,
        loadId,
        grossRate: grossCents,
        driverPay: Math.round(grossCents * 0.8),
        netProfit: grossCents - Math.round(grossCents * 0.8),
        invoiceStatus: options.paid === true ? "Paid" : "Overdue",
        dueDate: new Date("2026-07-15T00:00:00.000Z"),
        ...(paidAmountCents !== null ? {
          paidAmountCents,
          ...(options.paid === true
            ? { paidDate: new Date("2026-08-01T00:00:00.000Z") }
            : {}),
        } : {}),
      },
    });

    // The DRAFT, in `proposedArgs` — inert JSON the handler re-validates and
    // re-derives against live rows before a byte can leave.
    const draft: DunningPayload = {
      financialsId,
      customerId,
      level: 2,
      context: {
        level: 2,
        brokerName,
        orgName: "JKX",
        items: [
          {
            financialsId,
            invoiceNumber: null,
            loadNumber,
            loadId,
            grossRateCents: draftCents,
            dueDate: "2026-07-15",
            daysPastDue: 35,
            perInvoiceLevel: 2,
          },
        ],
        totalCents: draftCents,
      },
      subject: "stored draft subject (re-rendered from live rows before sending)",
      body: "stored draft body (re-rendered from live rows before sending)",
    };

    await tx.inboxItem.create({
      data: {
        id: itemId,
        orgId: ORG_ID,
        threadId: `v1:${ORG_ID}:item:${itemId}`,
        graphKey: "arGraph",
        graphVersion: "0.0.0-inert",
        sourceType: "financials",
        sourceId: financialsId,
        sourceAgent: "ar",
        sourceChannel: "agent",
        kind: "ar_dunning_draft",
        reasonCode: "overdue",
        entityType: "Customer",
        entityId: customerId,
        customerId,
        loadId,
        financialsId,
        proposedActionKey: ACTION_SEND_DUNNING,
        proposedArgs: draft as unknown as object,
        proposedBy: "rule",
        priorityRank: 200,
        priorityAt: NOW,
        sourceFingerprint: FINGERPRINT,
        state: options.state ?? "Open",
        exposureCents: draftCents,
        exposureBand: 0,
        exposureBasis: "invoice",
      },
    });
  });

  return { itemId, customerId, loadId, financialsId, connectionId, toEmail, grossCents };
}

export function dunningEventsForSend(sendId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.dunningEvent.findMany({ where: { orgId: ORG_ID, sendId }, orderBy: { sentAt: "asc" } })
  );
}

export function dunningEventsForInvoice(financialsId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.dunningEvent.findMany({ where: { orgId: ORG_ID, financialsId } })
  );
}

export function sendAttemptsForOrg() {
  return withOrg(ORG_ID, (tx) =>
    tx.gmailSendAttempt.findMany({ where: { orgId: ORG_ID }, orderBy: { createdAt: "asc" } })
  );
}
