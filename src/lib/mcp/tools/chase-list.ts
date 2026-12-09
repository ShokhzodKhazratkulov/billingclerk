import { isDriverCollectionMethod } from "@/lib/collection-method";
import { z } from "zod";
import {
  isChaseable,
  proposeForInvoice,
  type OpenInvoice,
  type PriorSend,
} from "@/lib/ar-agent/propose";
import {
  computeBrokerRisk,
  type OpenInvoiceRow,
  type PaidInvoiceRow,
} from "@/lib/ar-agent/risk";
import {
  countsTowardCooldown,
  countsTowardEscalationLevel,
} from "@/lib/ar-agent/outcome";
import { dayNumberUTC, startOfDayUTC } from "@/lib/date-utils";
import {
  shapeMcpCustomerArRollup,
  type McpCustomerArSource,
} from "@/lib/mcp/customer-ar-rollup";
import {
  listEnvelope,
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import {
  defineMcpTool,
  MCP_LIST_TOTALS_INSTRUCTION,
} from "@/lib/mcp/tool-definition";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import { invoiceArBalanceCents } from "@/lib/payments/payment-view";

const PAGE_SIZE = 50;

interface ChaseFinancials {
  invoiceVoidedAt?: Date | string | null;
  id: string;
  grossRate: number;
  invoiceAccessorialCents?: number | null;
  invoiceStatus: string;
  dueDate: Date | string | null;
  paidDate: Date | string | null;
  paidAmountCents: number | null;
  writeOffCents?: number | null;
}

interface ChaseCustomerSource extends McpCustomerArSource {
  loads: Array<{
    status: string;
    paymentMethod: string | null;
    financials: ChaseFinancials | null;
  }>;
}

interface ChaseEvent {
  customerId: string;
  financialsId: string;
  level: number;
  outcome: string;
  sentAt: Date | string;
}

interface ChaseReply {
  customerId: string | null;
  receivedAt: Date | string;
}

interface ChaseFollowUp {
  customerId: string;
  kind: string;
  pausedUntil: Date | string;
  promisedDate: Date | string | null;
  createdAt: Date | string;
}

export const CHASE_LIST_OUTPUT_ALLOWLIST = [
  "items.customerId",
  "items.brokerName",
  "items.pastDueCents",
  "items.pastDueFormatted",
  "items.openArCents",
  "items.openArFormatted",
  "items.pastDueInvoiceCount",
  "items.daysOverdue",
  "items.lastContact.at",
  "items.lastContact.type",
  "items.lastContact.coverage",
  "items.promise.status",
  "items.promise.kind",
  "items.promise.promisedDate",
  "items.promise.pausedUntil",
  "items.suggestedMove",
  "items.deepLink",
  "returned",
  "totalCount",
  "truncated",
  "totals.brokerCount",
  "totals.pastDueCents",
  "totals.pastDueFormatted",
  "totals.openArCents",
  "totals.openArFormatted",
  "asOf",
  "deepLink",
] as const;

function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function latestByCustomer<T extends { customerId: string }>(
  rows: readonly T[],
  dateOf: (row: T) => Date | string
): Map<string, T> {
  const latest = new Map<string, T>();
  for (const row of rows) {
    const current = latest.get(row.customerId);
    if (
      !current ||
      new Date(dateOf(row)).getTime() > new Date(dateOf(current)).getTime()
    ) {
      latest.set(row.customerId, row);
    }
  }
  return latest;
}

function suggestedMoveForCustomer(
  customer: ChaseCustomerSource,
  events: readonly ChaseEvent[],
  followUp: ChaseFollowUp | undefined,
  risk: ReturnType<typeof computeBrokerRisk> extends Map<string, infer T>
    ? T | undefined
    : never,
  asOf: Date
): string {
  if (followUp?.kind === "promise") return "wait_for_promise";
  if (followUp?.kind === "dispute-hold") return "hold_dispute";

  // IDENTICAL CONSTRUCTION TO ar-agent/run.ts (G-Δ2). This calls the SAME
  // proposeForInvoice, so without the two-predicate split the MCP chase list
  // would reproduce the exact ladder fabrication the live agent was fixed for —
  // an unknown level-2 touch driving a level-3 "final notice" suggestion with
  // zero confirmed contact. That is the C-17 shape verbatim: the fix lands in the
  // helper and a duplicated call site keeps the old filter.
  const sentByFinancials = new Map<string, PriorSend[]>();
  const level3Count = new Map<string, number>();
  for (const event of events) {
    if (event.customerId !== customer.id) continue;
    const cools = countsTowardCooldown(event.outcome);
    const reached = countsTowardEscalationLevel(event.outcome);
    if (!cools && !reached) continue;
    const sends = sentByFinancials.get(event.financialsId) ?? [];
    sends.push({ level: event.level, sentAt: event.sentAt, cools, reached });
    sentByFinancials.set(event.financialsId, sends);
    if (reached && event.level === 3) {
      level3Count.set(
        event.financialsId,
        (level3Count.get(event.financialsId) ?? 0) + 1
      );
    }
  }

  let maxLevel = 0;
  let hasPendingPastDue = false;
  for (const load of customer.loads) {
    if (
      load.status === "Cancelled" ||
      isDriverCollectionMethod(load.paymentMethod) ||
      !load.financials ||
      load.financials.invoiceVoidedAt != null ||
      load.financials.invoiceStatus === "Paid"
    ) {
      continue;
    }
    if (load.financials.invoiceStatus === "Pending") {
      const dueDate = load.financials.dueDate
        ? new Date(load.financials.dueDate)
        : null;
      hasPendingPastDue =
        hasPendingPastDue ||
        (dueDate != null &&
          !Number.isNaN(dueDate.getTime()) &&
          dayNumberUTC(dueDate) < dayNumberUTC(asOf));
      continue;
    }
    const openCents = invoiceArBalanceCents(
      load.financials.grossRate,
      load.financials.paidAmountCents,
      load.financials.writeOffCents ?? null,
      load.financials.invoiceAccessorialCents ?? 0,
    );
    if (openCents <= 0) continue;
    const invoice: OpenInvoice = {
      financialsId: load.financials.id,
      customerId: customer.id,
      invoiceStatus: load.financials.invoiceStatus,
      paidDate: load.financials.paidDate,
      dueDate: load.financials.dueDate,
      grossRateCents: openCents,
      priorSends: sentByFinancials.get(load.financials.id) ?? [],
      priorLevel3Cycles: level3Count.get(load.financials.id) ?? 0,
    };
    maxLevel = Math.max(
      maxLevel,
      proposeForInvoice(invoice, risk, asOf)?.level ?? 0
    );
  }

  if (maxLevel === 4) return "flag_for_call";
  if (maxLevel === 3) return "send_final_notice";
  if (maxLevel === 2) return "send_firm_reminder";
  if (maxLevel === 1) return "send_gentle_reminder";
  if (hasPendingPastDue) return "send_invoice";
  return "no_action";
}

export function shapeChaseList(
  customers: readonly ChaseCustomerSource[],
  events: readonly ChaseEvent[],
  replies: readonly ChaseReply[],
  followUps: readonly ChaseFollowUp[],
  asOf: Date
) {
  const rollup = shapeMcpCustomerArRollup(customers, asOf).filter(
    (row) => row.pastDueCents > 0
  );
  const customerById = new Map(customers.map((row) => [row.id, row] as const));
  // "LAST CHASE" for the chase list — the COOLDOWN set (accepted|unknown), and
  // deliberately NOT the ladder set used by suggestedMoveForCustomer above. The
  // question this answers is "when did we last put something in front of this
  // broker?", which must include a touch we cannot prove landed: telling an
  // operator we have not contacted a broker in 30 days, when in fact we sent
  // something 2 days ago that Gmail never confirmed, is how they end up calling
  // about an email the broker already has. (F-Δ2 — two sets, four lines apart,
  // on purpose.)
  const sentEvents = events.filter((event) => countsTowardCooldown(event.outcome));
  const latestSent = latestByCustomer(sentEvents, (row) => row.sentAt);
  const latestReply = latestByCustomer(
    replies.filter(
      (row): row is ChaseReply & { customerId: string } => row.customerId != null
    ),
    (row) => row.receivedAt
  );
  const activeFollowUp = latestByCustomer(followUps, (row) => row.createdAt);

  const paidRows: PaidInvoiceRow[] = [];
  const openRows: OpenInvoiceRow[] = [];
  for (const customer of customers) {
    for (const load of customer.loads) {
      const financials = load.financials;
      // Mirror ar-agent/run.ts's risk population exactly. Cancelled state is
      // deliberately irrelevant here: the live agent keys paid history and
      // open exposure on BILL invoice lifecycle fields, while the UI rollup
      // separately keeps Cancelled loads off the collectible chase list.
      if (!financials || load.paymentMethod !== "BILL") {
        continue;
      }
      if (financials.invoiceStatus === "Paid") {
        paidRows.push({
          customerId: customer.id,
          dueDate: financials.dueDate,
          paidDate: financials.paidDate,
          paidAmountCents: financials.paidAmountCents,
          grossRate: invoiceFaceValueCents(
            financials.grossRate,
            financials.invoiceAccessorialCents ?? 0,
          ),
        });
      } else if (
        isChaseable(financials.invoiceStatus) &&
        financials.paidDate == null
      ) {
        const openCents = invoiceArBalanceCents(
          financials.grossRate,
          financials.paidAmountCents,
          financials.writeOffCents ?? null,
          financials.invoiceAccessorialCents ?? 0,
        );
        if (openCents > 0) {
          openRows.push({
            customerId: customer.id,
            grossRate: openCents,
          });
        }
      }
    }
  }
  const riskByCustomer = computeBrokerRisk(paidRows, openRows);

  const allItems = rollup.map((row) => {
    const sent = latestSent.get(row.customerId);
    const reply = latestReply.get(row.customerId);
    const sentAt = sent ? new Date(sent.sentAt) : null;
    const replyAt = reply ? new Date(reply.receivedAt) : null;
    const latestIsReply =
      replyAt != null && (sentAt == null || replyAt.getTime() > sentAt.getTime());
    const followUp = activeFollowUp.get(row.customerId);
    const customer = customerById.get(row.customerId);
    if (!customer) throw new Error("Chase rollup lost its source customer");

    return {
      customerId: row.customerId,
      brokerName: wrapUntrustedContent(row.brokerName),
      pastDueCents: row.pastDueCents,
      pastDueFormatted: formatUSD(row.pastDueCents),
      openArCents: row.openArCents,
      openArFormatted: formatUSD(row.openArCents),
      pastDueInvoiceCount: row.pastDueInvoiceCount,
      daysOverdue: row.oldestPastDueDays,
      lastContact: {
        at: latestIsReply ? iso(replyAt) : iso(sentAt),
        type: latestIsReply
          ? "inbound_reply"
          : sentAt
            ? "outbound_dunning"
            : "none",
        coverage: "automated_outbound_and_inbound_replies",
      },
      promise: {
        status: followUp ? "active" : "none",
        kind: followUp?.kind ?? null,
        promisedDate: iso(followUp?.promisedDate),
        pausedUntil: iso(followUp?.pausedUntil),
      },
      suggestedMove: suggestedMoveForCustomer(
        customer,
        events,
        followUp,
        riskByCustomer.get(row.customerId),
        asOf
      ),
      deepLink: mcpDeepLink(
        `/billing?q=${encodeURIComponent(row.brokerName)}`
      ),
    };
  });

  return {
    allItems,
    totals: {
      brokerCount: allItems.length,
      pastDueCents: allItems.reduce((sum, row) => sum + row.pastDueCents, 0),
      openArCents: allItems.reduce((sum, row) => sum + row.openArCents, 0),
    },
  };
}

export function createGetChaseListTool() {
  return defineMcpTool({
    name: "get_chase_list",
    title: "Get chase list",
    kind: "list",
    description: `Return every broker with any past-due AR in the same oldest-first order as the live dashboard call list, with safe contact coverage and the deterministic AR-agent next move. ${MCP_LIST_TOTALS_INSTRUCTION}`,
    inputSchema: z.object({}).strict(),
    outputAllowlist: CHASE_LIST_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_chase_list",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async (_input, context) => {
      const asOf = new Date();
      return context.read(async ({ db, orgId }) => {
        const customers = await db.customer.findMany({
          where: { orgId },
          select: {
            id: true,
            name: true,
            loads: {
              where: { orgId, financials: { isNot: null } },
              select: {
                status: true,
                paymentMethod: true,
                financials: {
                  select: {
                    id: true,
                    invoicedAt: true,
                    invoiceVoidedAt: true,
                    invoiceNumber: true,
                    grossRate: true,
                    invoiceAccessorialCents: true,
                    invoiceStatus: true,
                    dueDate: true,
                    paidDate: true,
                    paidAmountCents: true,
                    writeOffCents: true,
                  },
                },
              },
            },
          },
        });
        const customerIds = customers.map((customer) => customer.id);
        const [events, replies, followUps] =
          customerIds.length === 0
            ? [[], [], []]
            : await Promise.all([
                db.dunningEvent.findMany({
                  where: { orgId, customerId: { in: customerIds } },
                  select: {
                    customerId: true,
                    financialsId: true,
                    level: true,
                    outcome: true,
                    sentAt: true,
                  },
                }),
                db.brokerReply.findMany({
                  where: { orgId, customerId: { in: customerIds } },
                  select: { customerId: true, receivedAt: true },
                }),
                db.arFollowUp.findMany({
                  where: {
                    orgId,
                    customerId: { in: customerIds },
                    status: "active",
                    pausedUntil: { gte: startOfDayUTC(asOf) },
                  },
                  select: {
                    customerId: true,
                    kind: true,
                    pausedUntil: true,
                    promisedDate: true,
                    createdAt: true,
                  },
                }),
              ]);

        const shaped = shapeChaseList(
          customers,
          events,
          replies,
          followUps,
          asOf
        );
        const items = shaped.allItems.slice(0, PAGE_SIZE);
        return listEnvelope({
          items,
          totalCount: shaped.allItems.length,
          totals: {
            brokerCount: shaped.totals.brokerCount,
            pastDueCents: shaped.totals.pastDueCents,
            pastDueFormatted: formatUSD(shaped.totals.pastDueCents),
            openArCents: shaped.totals.openArCents,
            openArFormatted: formatUSD(shaped.totals.openArCents),
          },
          asOf,
          deepLink: mcpDeepLink("/"),
          allowlist: CHASE_LIST_OUTPUT_ALLOWLIST,
        });
      });
    },
  });
}
