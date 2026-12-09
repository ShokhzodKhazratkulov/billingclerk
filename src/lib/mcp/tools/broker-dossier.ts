import { z } from "zod";
import { startOfDayUTC } from "@/lib/date-utils";
import {
  BROKER_DOSSIER_OUTPUT_ALLOWLIST,
  shapeBrokerDossier,
} from "@/lib/mcp/broker-dossier-shape";
import { detailEnvelope, mcpDeepLink } from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";

const inputSchema = z
  .object({
    customerId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,100}$/),
  })
  .strict();

const INVOICE_SELECT = {
  grossRate: true,
  invoiceAccessorialCents: true,
  paidAmountCents: true,
  writeOffCents: true,
  invoiceStatus: true,
  invoiceNumber: true,
  dueDate: true,
  invoicedAt: true,
  paidDate: true,
} as const;
const LOAD_FINANCIALS_SELECT = {
  ...INVOICE_SELECT,
  invoiceVoidedAt: true,
  id: true,
  driverPay: true,
  netProfit: true,
} as const;

export function createGetBrokerDossierTool() {
  return defineMcpTool({
    name: "get_broker_dossier",
    title: "Get broker dossier",
    kind: "detail",
    description:
      "Return a tenant-scoped broker dossier using invoice-owning Financials and ledger reductions once per invoice, truthful invoice-to-payment and due-to-payment timing, bounded full-total lists, and contact availability without contact PII.",
    inputSchema,
    outputAllowlist: BROKER_DOSSIER_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_broker_dossier",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async ({ customerId }, context) => {
      const asOf = new Date();
      return context.read(
        async ({ db, orgId }) => {
          const customer = await db.customer.findUnique({
            where: { orgId_id: { orgId, id: customerId } },
            select: {
              id: true,
              name: true,
              status: true,
              paymentTerms: true,
              contactName: true,
              email: true,
              phone: true,
              orders: {
                where: { orgId, paymentMethod: "BILL", voidedAt: null },
                select: {
                  id: true,
                  paymentMethod: true,
                  voidedAt: true,
                  financials: { select: { grossRate: true, invoiceStatus: true, invoiceNumber: true, invoiceAccessorialCents: true, paidAmountCents: true, dueDate: true, invoicedAt: true, paidDate: true } },
                  loads: {
                    // Load.status is non-nullable; only active rows belong here.
                    // prisma-not-ok: excluding Cancelled is intentional.
                    where: { orgId, status: { not: "Cancelled" } },
                    orderBy: [{ splitSequence: "asc" }, { id: "asc" }],
                    select: { id: true, status: true },
                  },
                },
              },
            },
          });
          if (!customer) {
            return detailEnvelope({
              item: { result: "not_found", customerId },
              asOf,
              deepLink: mcpDeepLink("/billing"),
              allowlist: BROKER_DOSSIER_OUTPUT_ALLOWLIST,
            });
          }

          const [loads, chases, followUps] = await Promise.all([
            db.load.findMany({
              where: {
                orgId,
                customerId,
                paymentMethod: "BILL",
              },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              select: {
                id: true,
                orderId: true,
                loadNumber: true,
                status: true,
                origin: true,
                destination: true,
                paymentMethod: true,
                createdAt: true,
                financials: { select: LOAD_FINANCIALS_SELECT },
                compensation: {
                  select: {
                    allocatedGrossCents: true,
                    driverPayCents: true,
                    netProfitCents: true,
                    allocationStatus: true,
                  },
                },
                order: {
                  select: { financials: { select: INVOICE_SELECT } },
                },
              },
            }),
            db.dunningEvent.findMany({
              where: { orgId, customerId },
              orderBy: [{ sentAt: "desc" }, { id: "desc" }],
              take: 1,
              select: {
                id: true,
                sentAt: true,
                level: true,
                channel: true,
                outcome: true,
              },
            }),
            db.arFollowUp.findMany({
              where: {
                orgId,
                customerId,
                status: "active",
                pausedUntil: { gte: startOfDayUTC(asOf) },
              },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 1,
              select: {
                id: true,
                kind: true,
                pausedUntil: true,
                promisedDate: true,
                status: true,
                createdAt: true,
              },
            }),
          ]);

          return detailEnvelope({
            item: shapeBrokerDossier(
              { customer, loads, chases, followUps },
              asOf
            ),
            asOf,
            deepLink: mcpDeepLink(
              `/billing?q=${encodeURIComponent(customer.name)}`
            ),
            allowlist: BROKER_DOSSIER_OUTPUT_ALLOWLIST,
          });
        },
        { entityType: "Customer", entityId: customerId }
      );
    },
  });
}
