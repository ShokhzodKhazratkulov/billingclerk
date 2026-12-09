import { z } from "zod";
import { operationalMoney } from "@/lib/load-money";
import {
  detailEnvelope,
  mcpDeepLink,
  wrapUntrustedContent,
} from "@/lib/mcp/envelope";
import { defineMcpTool } from "@/lib/mcp/tool-definition";
import { formatUSD } from "@/lib/money";

const DOCUMENT_LIMIT = 20;
const EVIDENCE_LIMIT = 20;
const REPLY_LIMIT = 10;
const INSPECTION_LIMIT = 50;

const inputSchema = z
  .object({
    loadId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,100}$/),
  })
  .strict();

type DateValue = Date | string;

interface PacketInvoice {
  invoiceStatus: string;
  invoiceNumber: string | null;
  dueDate: DateValue | null;
  invoicedAt: DateValue | null;
  sentAt: DateValue | null;
  paidDate: DateValue | null;
  paidAmountCents: number | null;
}

export interface PacketLoad {
  id: string;
  loadNumber: string | null;
  customerName: string;
  status: string;
  origin: string;
  destination: string;
  paymentMethod: string;
  createdAt: DateValue;
  pickupDate: DateValue | null;
  deliveryDate: DateValue | null;
  financials: (PacketInvoice & {
    id: string;
    grossRate: number;
    driverPay: number;
    netProfit: number;
  }) | null;
  compensation: {
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
    allocationStatus: string;
  } | null;
  tripLoads: readonly {
    trip: { id: string; tripNumber: string; status: string };
  }[];
  order: {
    financials: (PacketInvoice & { id: string; grossRate: number }) | null;
    /** Every sibling is selected only to resolve P6 compatibility provenance. */
    loads: readonly {
      id: string;
      financials: { id: string } | null;
    }[];
  } | null;
}

export interface PacketDocument {
  id: string;
  filename: string | null;
  mime: string | null;
  kind: string;
  source: string;
  createdAt: DateValue;
}

export interface PacketEvidence {
  id: string;
  amountCents: number | null;
  evidenceDate: DateValue | null;
  method: string;
  parsedBy: string;
  status: string;
  createdAt: DateValue;
}

export interface PacketReply {
  id: string;
  fromEmail: string;
  subject: string | null;
  receivedAt: DateValue;
  parsedKind: string | null;
  parsedConfidence: number | null;
  parsedPromisedDate: DateValue | null;
}

export interface PacketInspection {
  id: string;
  status: string;
  pickupSignedAt: DateValue | null;
  deliverySignedAt: DateValue | null;
  createdAt: DateValue;
  _count: { photos: number; damages: number };
}

export interface LoadPacketSources {
  documents: readonly PacketDocument[];
  paymentEvidence: readonly PacketEvidence[];
  emailMetadata: readonly PacketReply[];
  inspections: readonly PacketInspection[];
}

export const LOAD_PACKET_OUTPUT_ALLOWLIST = [
  "item.result",
  "item.loadId",
  "item.loadNumber",
  "item.brokerName",
  "item.status",
  "item.origin",
  "item.destination",
  "item.paymentMethod",
  "item.executionScope",
  "item.deepLink",
  "item.trip.tripId",
  "item.trip.tripNumber",
  "item.trip.status",
  "item.trip.deepLink",
  "item.money.scope",
  "item.money.grossCents",
  "item.money.grossFormatted",
  "item.money.driverPayCents",
  "item.money.driverPayFormatted",
  "item.money.netCents",
  "item.money.netFormatted",
  "item.invoice.status",
  "item.invoice.invoiceNumber",
  "item.invoice.dueDate",
  "item.invoice.invoicedAt",
  "item.invoice.sentAt",
  "item.invoice.paidDate",
  "item.invoice.receivedKnown",
  "item.invoice.receivedCents",
  "item.invoice.receivedFormatted",
  "item.timeline.createdAt",
  "item.timeline.pickupDate",
  "item.timeline.deliveryDate",
  "item.documents.items.documentId",
  "item.documents.items.filename",
  "item.documents.items.mime",
  "item.documents.items.kind",
  "item.documents.items.source",
  "item.documents.items.createdAt",
  "item.documents.items.deepLink",
  "item.documents.returned",
  "item.documents.totalCount",
  "item.documents.truncated",
  "item.documents.totals.recordCount",
  "item.paymentEvidence.items.evidenceId",
  "item.paymentEvidence.items.amountKnown",
  "item.paymentEvidence.items.amountCents",
  "item.paymentEvidence.items.amountFormatted",
  "item.paymentEvidence.items.evidenceDate",
  "item.paymentEvidence.items.method",
  "item.paymentEvidence.items.parsedBy",
  "item.paymentEvidence.items.status",
  "item.paymentEvidence.returned",
  "item.paymentEvidence.totalCount",
  "item.paymentEvidence.truncated",
  "item.paymentEvidence.totals.recordCount",
  "item.emailMetadata.items.replyId",
  "item.emailMetadata.items.from",
  "item.emailMetadata.items.subject",
  "item.emailMetadata.items.receivedAt",
  "item.emailMetadata.items.parsedKind",
  "item.emailMetadata.items.parsedConfidence",
  "item.emailMetadata.items.parsedPromisedDate",
  "item.emailMetadata.items.deepLink",
  "item.emailMetadata.returned",
  "item.emailMetadata.totalCount",
  "item.emailMetadata.truncated",
  "item.emailMetadata.totals.recordCount",
  "item.inspections.items.inspectionId",
  "item.inspections.items.status",
  "item.inspections.items.pickupSignedAt",
  "item.inspections.items.deliverySignedAt",
  "item.inspections.items.photoCount",
  "item.inspections.items.damageCount",
  "item.inspections.items.deepLink",
  "item.inspections.returned",
  "item.inspections.totalCount",
  "item.inspections.truncated",
  "item.inspections.totals.recordCount",
  "item.inspections.totals.photoCount",
  "item.inspections.totals.damageCount",
  "asOf",
  "deepLink",
] as const;

function iso(value: DateValue | null | undefined): string | null {
  if (value == null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function wrapped(value: string | null): string | null {
  return value == null ? null : wrapUntrustedContent(value);
}

function newestFirst<T extends { id: string }>(
  rows: readonly T[],
  dateOf: (row: T) => DateValue
): T[] {
  return [...rows].sort(
    (left, right) =>
      new Date(dateOf(right)).getTime() - new Date(dateOf(left)).getTime() ||
      right.id.localeCompare(left.id)
  );
}

function nestedList<T>(items: T[], totalCount: number) {
  return {
    items,
    returned: items.length,
    totalCount,
    truncated: totalCount > items.length,
    totals: { recordCount: totalCount },
  };
}

/** Pure, runtime-safe projection of one load and its bounded metadata lists. */
export function shapeLoadPacket(
  load: PacketLoad,
  sources: LoadPacketSources
) {
  const deepLink = mcpDeepLink(
    `/billing?load=${encodeURIComponent(load.id)}`
  );
  const money = operationalMoney(load);
  const invoice = load.order?.financials ?? load.financials;
  const trip = load.tripLoads[0]?.trip ?? null;

  const documents = newestFirst(sources.documents, (row) => row.createdAt)
    .slice(0, DOCUMENT_LIMIT)
    .map((row) => ({
      documentId: row.id,
      filename: wrapped(row.filename),
      mime: wrapped(row.mime),
      kind: row.kind,
      source: row.source,
      createdAt: iso(row.createdAt),
      deepLink,
    }));
  const evidence = newestFirst(sources.paymentEvidence, (row) => row.createdAt)
    .slice(0, EVIDENCE_LIMIT)
    .map((row) => ({
      evidenceId: row.id,
      amountKnown: row.amountCents != null,
      ...(row.amountCents == null
        ? {}
        : {
            amountCents: row.amountCents,
            amountFormatted: formatUSD(row.amountCents),
          }),
      evidenceDate: iso(row.evidenceDate),
      method: row.method,
      parsedBy: row.parsedBy,
      status: row.status,
    }));
  const replies = newestFirst(sources.emailMetadata, (row) => row.receivedAt)
    .slice(0, REPLY_LIMIT)
    .map((row) => ({
      replyId: row.id,
      from: wrapUntrustedContent(row.fromEmail),
      subject: wrapped(row.subject),
      receivedAt: iso(row.receivedAt),
      parsedKind: row.parsedKind,
      parsedConfidence: row.parsedConfidence,
      parsedPromisedDate: iso(row.parsedPromisedDate),
      deepLink,
    }));
  const allInspections = newestFirst(
    sources.inspections,
    (row) => row.createdAt
  );
  const inspections = allInspections.slice(0, INSPECTION_LIMIT).map((row) => ({
    inspectionId: row.id,
    status: row.status,
    pickupSignedAt: iso(row.pickupSignedAt),
    deliverySignedAt: iso(row.deliverySignedAt),
    photoCount: row._count.photos,
    damageCount: row._count.damages,
    deepLink,
  }));
  const inspectionTotals = allInspections.reduce(
    (totals, row) => ({
      recordCount: totals.recordCount + 1,
      photoCount: totals.photoCount + row._count.photos,
      damageCount: totals.damageCount + row._count.damages,
    }),
    { recordCount: 0, photoCount: 0, damageCount: 0 }
  );

  return {
    result: "ok",
    loadId: load.id,
    loadNumber: wrapped(load.loadNumber),
    brokerName: wrapUntrustedContent(load.customerName),
    status: load.status,
    origin: wrapUntrustedContent(load.origin),
    destination: wrapUntrustedContent(load.destination),
    paymentMethod: load.paymentMethod,
    executionScope: trip ? "trip" : "directLoad",
    deepLink,
    ...(trip
      ? {
          trip: {
            tripId: trip.id,
            tripNumber: trip.tripNumber,
            status: trip.status,
            deepLink: mcpDeepLink(`/trips?trip=${encodeURIComponent(trip.id)}`),
          },
        }
      : {}),
    ...(money
      ? {
          money: {
            scope: trip ? "tripLoadRevenue" : "directLoad",
            grossCents: money.gross,
            grossFormatted: formatUSD(money.gross),
            ...(trip
              ? {}
              : {
                  driverPayCents: money.driverPay,
                  driverPayFormatted: formatUSD(money.driverPay),
                  netCents: money.net,
                  netFormatted: formatUSD(money.net),
                }),
          },
        }
      : {}),
    invoice: {
      status: invoice?.invoiceStatus ?? null,
      invoiceNumber: wrapped(invoice?.invoiceNumber ?? null),
      dueDate: iso(invoice?.dueDate),
      invoicedAt: iso(invoice?.invoicedAt),
      sentAt: iso(invoice?.sentAt),
      paidDate: iso(invoice?.paidDate),
      receivedKnown: invoice?.paidAmountCents != null,
      ...(invoice?.paidAmountCents == null
        ? {}
        : {
            receivedCents: invoice.paidAmountCents,
            receivedFormatted: formatUSD(invoice.paidAmountCents),
          }),
    },
    timeline: {
      createdAt: iso(load.createdAt),
      pickupDate: iso(load.pickupDate),
      deliveryDate: iso(load.deliveryDate),
    },
    documents: nestedList(documents, sources.documents.length),
    paymentEvidence: nestedList(evidence, sources.paymentEvidence.length),
    emailMetadata: nestedList(replies, sources.emailMetadata.length),
    inspections: {
      items: inspections,
      returned: inspections.length,
      totalCount: inspectionTotals.recordCount,
      truncated: inspectionTotals.recordCount > inspections.length,
      totals: inspectionTotals,
    },
  };
}

export function createGetLoadPacketTool() {
  return defineMcpTool({
    name: "get_load_packet",
    title: "Get load packet",
    kind: "detail",
    description:
      "Return one tenant-scoped load packet with canonical revenue, execution scope, invoice and timeline facts, and bounded document, evidence, reply, and inspection metadata. Trip child Loads link to their Trip and omit misleading per-load driver pay/contribution. Raw documents, messages, storage pointers, payment references, and driver data are never returned.",
    inputSchema,
    outputAllowlist: LOAD_PACKET_OUTPUT_ALLOWLIST,
    auditAction: "mcp.get_load_packet",
    minRole: ["owner", "admin", "accountant"],
    acceptsFreeText: false,
    handler: async ({ loadId }, context) => {
      const asOf = new Date();
      const deepLink = mcpDeepLink(
        `/billing?load=${encodeURIComponent(loadId)}`
      );
      return context.read(
        async ({ db, orgId }) => {
          const load = await db.load.findFirst({
            where: { id: loadId, orgId },
            select: {
              id: true,
              loadNumber: true,
              customerName: true,
              status: true,
              origin: true,
              destination: true,
              paymentMethod: true,
              createdAt: true,
              pickupDate: true,
              deliveryDate: true,
              financials: {
                select: {
                  id: true,
                  grossRate: true,
                  driverPay: true,
                  netProfit: true,
                  invoiceStatus: true,
                  invoiceNumber: true,
                  dueDate: true,
                  invoicedAt: true,
                  sentAt: true,
                  paidDate: true,
                  paidAmountCents: true,
                },
              },
              compensation: {
                select: {
                  allocatedGrossCents: true,
                  driverPayCents: true,
                  netProfitCents: true,
                  allocationStatus: true,
                },
              },
              tripLoads: {
                where: { removedAt: null },
                take: 1,
                select: {
                  trip: {
                    select: { id: true, tripNumber: true, status: true },
                  },
                },
              },
              order: {
                select: {
                  financials: {
                    select: {
                      id: true,
                      grossRate: true,
                      invoiceStatus: true,
                      invoiceNumber: true,
                      dueDate: true,
                      invoicedAt: true,
                      sentAt: true,
                      paidDate: true,
                      paidAmountCents: true,
                    },
                  },
                  loads: {
                    where: { orgId },
                    orderBy: [{ splitSequence: "asc" }, { id: "asc" }],
                    select: {
                      id: true,
                      financials: { select: { id: true } },
                    },
                  },
                },
              },
            },
          });

          if (!load) {
            return detailEnvelope({
              item: { result: "not_found", loadId },
              asOf,
              deepLink,
              allowlist: LOAD_PACKET_OUTPUT_ALLOWLIST,
            });
          }

          // P6 split-created Loads have canonical OrderFinancials and confirmed
          // compensation but intentionally have no legacy Financials or source
          // Document of their own. Resolve metadata through every sibling on
          // the same already-org-scoped Order so an honest packet cannot show
          // empty evidence/replies/docs merely because the requested child was
          // created by a split.
          const relatedLoadIds = Array.from(
            new Set([
              load.id,
              ...(load.order?.loads.map((sibling) => sibling.id) ?? []),
            ])
          );
          const compatibilityFinancialsIds = Array.from(
            new Set(
              [
                load.financials?.id,
                ...(load.order?.loads.map(
                  (sibling) => sibling.financials?.id
                ) ?? []),
              ].filter((id): id is string => id != null)
            )
          );
          const evidenceFinancialsIds = Array.from(
            new Set([
              ...compatibilityFinancialsIds,
              ...(load.order?.financials?.id
                ? [load.order.financials.id]
                : []),
            ])
          );
          const [documents, paymentEvidence, dunningEvents, inspections] =
            await Promise.all([
              db.document.findMany({
                where: { orgId, loadId: { in: relatedLoadIds } },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: {
                  id: true,
                  filename: true,
                  mime: true,
                  kind: true,
                  source: true,
                  createdAt: true,
                },
              }),
              evidenceFinancialsIds.length > 0
                ? db.paymentEvidence.findMany({
                    where: {
                      orgId,
                      matchedFinancialsId: { in: evidenceFinancialsIds },
                    },
                    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                    select: {
                      id: true,
                      amountCents: true,
                      evidenceDate: true,
                      method: true,
                      parsedBy: true,
                      status: true,
                      createdAt: true,
                    },
                  })
                : [],
              compatibilityFinancialsIds.length > 0
                ? db.dunningEvent.findMany({
                    where: {
                      orgId,
                      financialsId: { in: compatibilityFinancialsIds },
                    },
                    select: { id: true },
                  })
                : [],
              db.loadInspection.findMany({
                where: { orgId, loadId },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: {
                  id: true,
                  status: true,
                  pickupSignedAt: true,
                  deliverySignedAt: true,
                  createdAt: true,
                  _count: { select: { photos: true, damages: true } },
                },
              }),
            ]);
          const dunningEventIds = dunningEvents.map((event) => event.id);
          const emailMetadata =
            dunningEventIds.length === 0
              ? []
              : await db.brokerReply.findMany({
                  where: { orgId, dunningEventId: { in: dunningEventIds } },
                  orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
                  select: {
                    id: true,
                    fromEmail: true,
                    subject: true,
                    receivedAt: true,
                    parsedKind: true,
                    parsedConfidence: true,
                    parsedPromisedDate: true,
                  },
                });

          return detailEnvelope({
            item: shapeLoadPacket(load, {
              documents,
              paymentEvidence,
              emailMetadata,
              inspections,
            }),
            asOf,
            deepLink,
            allowlist: LOAD_PACKET_OUTPUT_ALLOWLIST,
          });
        },
        { entityType: "Load", entityId: loadId }
      );
    },
  });
}
