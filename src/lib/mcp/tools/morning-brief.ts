import { z } from "zod";
import { dispatchPulse } from "@/lib/cockpit-engine";
import {
  arAging,
  loadsInPipeline,
} from "@/lib/dashboard-metrics";
import { operationalMoney } from "@/lib/load-money";
import {
  mcpCashMetricLoads,
  shapeMcpCashPosition,
} from "@/lib/mcp/cash-position";
import { readMcpCashInputs } from "@/lib/mcp/cash-position-read";
import { detailEnvelope, mcpDeepLink } from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";
import { formatUSD } from "@/lib/money";

export const MORNING_BRIEF_OUTPUT_ALLOWLIST = [
  "item.cash.receivables.pastDueCents",
  "item.cash.receivables.pastDueFormatted",
  "item.cash.receivables.dueWithin7Cents",
  "item.cash.receivables.dueWithin7Formatted",
  "item.cash.receivables.due8To30Cents",
  "item.cash.receivables.due8To30Formatted",
  "item.cash.receivables.due31PlusCents",
  "item.cash.receivables.due31PlusFormatted",
  "item.cash.receivables.noDueDateCents",
  "item.cash.receivables.noDueDateFormatted",
  "item.cash.receivables.outstandingCents",
  "item.cash.receivables.outstandingFormatted",
  "item.cash.receivables.openInvoiceCount",
  "item.cash.cod.knownOutstandingCents",
  "item.cash.cod.knownOutstandingFormatted",
  "item.cash.cod.reportedLoadCount",
  "item.cash.cod.unreportedDeliveredLoadCount",
  "item.cash.cod.coverage",
  "item.cash.payables.deliveredUnsettledDriverPayCents",
  "item.cash.payables.deliveredUnsettledDriverPayFormatted",
  "item.cash.payables.deliveredUnsettledDirectPayCents",
  "item.cash.payables.deliveredUnsettledDirectPayFormatted",
  "item.cash.payables.completedUnsettledTripPayCents",
  "item.cash.payables.completedUnsettledTripPayFormatted",
  "item.cash.payables.confirmedCompletedTripCount",
  "item.cash.payables.unconfirmedCompletedTripCount",
  "item.cash.payables.tripPayCoverage",
  "item.cash.payables.finalizedSettlementPayableCents",
  "item.cash.payables.finalizedSettlementPayableFormatted",
  "item.cash.payables.totalDriverPayableCents",
  "item.cash.payables.totalDriverPayableFormatted",
  "item.cash.netKnownCents",
  "item.cash.netKnownFormatted",
  "item.cash.formula",
  "item.arAging.currentCents",
  "item.arAging.currentFormatted",
  "item.arAging.d31To60Cents",
  "item.arAging.d31To60Formatted",
  "item.arAging.d61To90Cents",
  "item.arAging.d61To90Formatted",
  "item.arAging.d90PlusCents",
  "item.arAging.d90PlusFormatted",
  "item.arAging.overdueCents",
  "item.arAging.overdueFormatted",
  "item.arAging.totalCents",
  "item.arAging.totalFormatted",
  "item.deliveredNotInvoiced.loadCount",
  "item.deliveredNotInvoiced.grossCents",
  "item.deliveredNotInvoiced.grossFormatted",
  "item.settlementsDue.settlementCount",
  "item.settlementsDue.payableCents",
  "item.settlementsDue.payableFormatted",
  "item.codOutstanding.knownCents",
  "item.codOutstanding.knownFormatted",
  "item.codOutstanding.reportedLoadCount",
  "item.codOutstanding.unreportedDeliveredLoadCount",
  "item.codOutstanding.coverage",
  "item.agentInbox.proposedCount",
  "item.agentInbox.deepLink",
  "item.anomalies.pending",
  "item.anomalies.inTransit",
  "item.anomalies.delivered",
  "item.anomalies.unassigned",
  "item.anomalies.pastPickup",
  "item.anomalies.pastDelivery",
  "item.anomalies.proposedInbox",
  "asOf",
  "deepLink",
] as const;

export function shapeMorningBrief(
  cashInputs: Awaited<ReturnType<typeof readMcpCashInputs>>,
  proposedCount: number,
  asOf: Date
) {
  const cash = shapeMcpCashPosition(cashInputs, asOf);
  const metricLoads = mcpCashMetricLoads(cashInputs.loads);
  const aging = arAging(metricLoads, asOf.getTime());
  const unbilled = loadsInPipeline(metricLoads, "unbilled");
  const unbilledGross = unbilled.reduce(
    (sum, load) => sum + (operationalMoney(load)?.gross ?? 0),
    0
  );
  const pulse = dispatchPulse(metricLoads, asOf.getTime());

  return {
    cash,
    arAging: {
      currentCents: aging.current,
      currentFormatted: formatUSD(aging.current),
      d31To60Cents: aging.d31_60,
      d31To60Formatted: formatUSD(aging.d31_60),
      d61To90Cents: aging.d61_90,
      d61To90Formatted: formatUSD(aging.d61_90),
      d90PlusCents: aging.d90plus,
      d90PlusFormatted: formatUSD(aging.d90plus),
      overdueCents: aging.overdue,
      overdueFormatted: formatUSD(aging.overdue),
      totalCents: aging.total,
      totalFormatted: formatUSD(aging.total),
    },
    deliveredNotInvoiced: {
      loadCount: unbilled.length,
      grossCents: unbilledGross,
      grossFormatted: formatUSD(unbilledGross),
    },
    settlementsDue: {
      settlementCount: cashInputs.settlements.length,
      payableCents: cash.payables.finalizedSettlementPayableCents,
      payableFormatted: cash.payables.finalizedSettlementPayableFormatted,
    },
    codOutstanding: {
      knownCents: cash.cod.knownOutstandingCents,
      knownFormatted: cash.cod.knownOutstandingFormatted,
      reportedLoadCount: cash.cod.reportedLoadCount,
      unreportedDeliveredLoadCount: cash.cod.unreportedDeliveredLoadCount,
      coverage: cash.cod.coverage,
    },
    agentInbox: {
      proposedCount,
      deepLink: mcpDeepLink("/decisions"),
    },
    // B10: anomalies are exactly dispatchPulse's six facts plus Inbox Proposed.
    anomalies: { ...pulse, proposedInbox: proposedCount },
  };
}

export function createGetMorningBriefTool() {
  return defineMcpTool({
    name: "get_morning_brief",
    title: "Get morning brief",
    kind: "detail",
    description:
      "Return a one-screen operational brief with cash, AR aging, delivered-not-invoiced work, settlement payables, known COD coverage, open decision count, and the pinned dispatch pulse.",
    inputSchema: z.object({}).strict(),
    outputAllowlist: MORNING_BRIEF_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_morning_brief",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async (_input, context) => {
      const asOf = new Date();
      return context.read(async (readContext) => {
        const cashInputs = await readMcpCashInputs(readContext);
        // R11: "Inbox count" is the count of UNDECIDED spine items. Suppressed
        // and Resolved are excluded — a snoozed card is not waiting on the owner
        // this morning, and this brief's whole job is to say what is. `state` is
        // NOT NULL, so a positive `in` list is used rather than a negation.
        const proposedCount = await readContext.db.inboxItem.count({
          where: {
            orgId: readContext.orgId,
            state: { in: ["Open", "Processing", "Escalated", "Blocked"] },
          },
        });
        return detailEnvelope({
          item: shapeMorningBrief(cashInputs, proposedCount, asOf),
          asOf,
          deepLink: mcpDeepLink("/"),
          allowlist: MORNING_BRIEF_OUTPUT_ALLOWLIST,
        });
      });
    },
  });
}
