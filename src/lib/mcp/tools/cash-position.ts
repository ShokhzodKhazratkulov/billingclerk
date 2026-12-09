import { z } from "zod";
import { shapeMcpCashPosition } from "@/lib/mcp/cash-position";
import { readMcpCashInputs } from "@/lib/mcp/cash-position-read";
import { detailEnvelope, mcpDeepLink } from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";

export const CASH_POSITION_OUTPUT_ALLOWLIST = [
  "item.receivables.pastDueCents",
  "item.receivables.pastDueFormatted",
  "item.receivables.dueWithin7Cents",
  "item.receivables.dueWithin7Formatted",
  "item.receivables.due8To30Cents",
  "item.receivables.due8To30Formatted",
  "item.receivables.due31PlusCents",
  "item.receivables.due31PlusFormatted",
  "item.receivables.noDueDateCents",
  "item.receivables.noDueDateFormatted",
  "item.receivables.outstandingCents",
  "item.receivables.outstandingFormatted",
  "item.receivables.openInvoiceCount",
  "item.cod.knownOutstandingCents",
  "item.cod.knownOutstandingFormatted",
  "item.cod.reportedLoadCount",
  "item.cod.unreportedDeliveredLoadCount",
  "item.cod.coverage",
  "item.payables.deliveredUnsettledDriverPayCents",
  "item.payables.deliveredUnsettledDriverPayFormatted",
  "item.payables.deliveredUnsettledDirectPayCents",
  "item.payables.deliveredUnsettledDirectPayFormatted",
  "item.payables.completedUnsettledTripPayCents",
  "item.payables.completedUnsettledTripPayFormatted",
  "item.payables.confirmedCompletedTripCount",
  "item.payables.unconfirmedCompletedTripCount",
  "item.payables.tripPayCoverage",
  "item.payables.finalizedSettlementPayableCents",
  "item.payables.finalizedSettlementPayableFormatted",
  "item.payables.totalDriverPayableCents",
  "item.payables.totalDriverPayableFormatted",
  "item.netKnownCents",
  "item.netKnownFormatted",
  "item.formula",
  "asOf",
  "deepLink",
] as const;

export function createGetCashPositionTool() {
  return defineMcpTool({
    name: "get_cash_position",
    title: "Get cash position",
    kind: "detail",
    description:
      "Return full receivable timing, known reported COD, direct-load and completed-Trip driver payables, and the server-computed known net position. Coverage identifies unreported COD and completed Trips awaiting confirmed pay.",
    inputSchema: z.object({}).strict(),
    outputAllowlist: CASH_POSITION_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_cash_position",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async (_input, context) => {
      const asOf = new Date();
      return context.read(async (readContext) =>
        detailEnvelope({
          item: shapeMcpCashPosition(
            await readMcpCashInputs(readContext),
            asOf
          ),
          asOf,
          deepLink: mcpDeepLink("/billing"),
          allowlist: CASH_POSITION_OUTPUT_ALLOWLIST,
        })
      );
    },
  });
}
