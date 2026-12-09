import { NextRequest } from "next/server";
import { vi } from "vitest";

export type Fin = {
  id: string;
  grossRate: number;
  driverPay: number;
  netProfit: number;
  invoiceStatus: string;
  paidDate: Date | null;
  sentAt: Date | null;
  invoicedAt: Date | null;
  dueDate: Date | null;
  paymentReference?: string | null;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  invoiceNumber: string | null;
};

export function txFor(opts: {
  fin?: Partial<Fin>;
  driverId?: string | null;
  driver?: { id: string; marginPercent: number } | null;
  customer?: { id: string; status: string; email: string | null } | null;
  settledOnSettlementId?: string | null;
  settledLineCount?: number;
  settledTripMembershipCount?: number;
  paymentMethod?: string;
  status?: string;
  deliveryDate?: Date | null;
  documentParsedData?: unknown;
  activePaymentCount?: number;
  documentNeedsReview?: boolean;
  boardRows?: Array<{
    id: string;
    orderId: string | null;
    boardPosition: number | null;
    driverId: string | null;
    pickupDate: Date | null;
  }>;
}) {
  const fin: Fin = {
    id: "fin1",
    grossRate: 100000,
    driverPay: 0,
    netProfit: 100000,
    invoiceStatus: "Invoiced",
    paidDate: null,
    sentAt: null,
    invoicedAt: null,
    dueDate: null,
    paidAmountCents: null,
    writeOffCents: null,
    invoiceNumber: null,
    ...opts.fin,
  };
  const current = {
    id: "load1",
    orgId: "org1",
    orderId: null,
    driverId: opts.driverId ?? null,
    status: opts.status ?? "Delivered",
    paymentMethod: opts.paymentMethod ?? "BILL",
    paymentTerms: "Net 30",
    deliveryDate: opts.deliveryDate === undefined ? new Date("2026-07-01T00:00:00Z") : opts.deliveryDate,
    promisedDeliveryDate: null,
    pickupDate: null,
    settledOnSettlementId: opts.settledOnSettlementId ?? null,
    financials: fin,
  };
  const updateSpy = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    return { ...current, ...data, financials: fin };
  });
  const createSpy = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const createdDriverId = typeof data.driverId === "string" ? data.driverId : null;
    const nested = data.financials as { create?: Record<string, unknown> } | undefined;
    return {
      id: "newload",
      ...data,
      driverId: createdDriverId,
      financials: nested?.create ? { id: "newfin", ...nested.create } : null,
    };
  });
  const documentUpdateMany = vi.fn(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => ({
      count: args ? 1 : 0,
    })
  );
  const boardUpdateMany = vi.fn(async () => ({ count: 1 }));
  return {
    $queryRaw: vi.fn(async () => [{ id: "load1" }]),
    $executeRaw: vi.fn(async () => 1),
    _update: updateSpy,
    _create: createSpy,
    _documentUpdateMany: documentUpdateMany,
    _boardUpdateMany: boardUpdateMany,
    load: {
      findFirst: vi.fn(async () => current),
      findMany: vi.fn(async ({ where }: { where: { id?: { in: string[] }; OR?: unknown[] } }) => {
        if (where.OR) return opts.boardRows ?? [];
        return (where.id?.in ?? []).map((id) => opts.boardRows?.find((row) => row.id === id) ?? ({
          id,
          orderId: null,
          boardPosition: null,
          driverId: null,
          pickupDate: null,
        }));
      }),
      updateMany: boardUpdateMany,
      update: updateSpy,
      create: createSpy,
    },
    codCollection: { findFirst: vi.fn(async () => null) },
    vehicleMovement: { findFirst: vi.fn(async () => null) },
    settlementLine: {
      count: vi.fn(async () => opts.settledLineCount ?? 0),
    },
    tripLoad: {
      count: vi.fn(async () => opts.settledTripMembershipCount ?? 0),
    },
    driver: {
      findFirst: vi.fn(async () => opts.driver ?? null),
    },
    customer: {
      findUnique: vi.fn(async () => opts.customer ?? null),
    },
    financials: {
      findFirst: vi.fn(async () => fin),
      findFirstOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => ({
        ...fin,
        id: where.id,
      })),
    },
    invoicePayment: {
      count: vi.fn(async () => opts.activePaymentCount ?? 0),
    },
    document: {
      findFirst: vi.fn(async () => ({
        id: "doc1",
        needsReview: opts.documentNeedsReview ?? false,
        parsedData: opts.documentParsedData ?? {},
      })),
      updateMany: documentUpdateMany,
    },
  };
}

export function put(body: unknown) {
  return new NextRequest("http://x/api/loads", { method: "PUT", body: JSON.stringify(body) });
}

export function patch(body: unknown) {
  return new NextRequest("http://x/api/loads", { method: "PATCH", body: JSON.stringify(body) });
}

export function post(body: unknown) {
  return new NextRequest("http://x/api/loads", { method: "POST", body: JSON.stringify(body) });
}

export function writtenFinancials(tx: ReturnType<typeof txFor>): Record<string, unknown> | null {
  const call = tx._update.mock.calls[0];
  if (!call) return null;
  const data = (call[0] as { data: Record<string, unknown> }).data;
  const fin = data.financials as { upsert?: { update?: Record<string, unknown> } } | undefined;
  return fin?.upsert?.update ?? null;
}

export function createdFinancials(tx: ReturnType<typeof txFor>): Record<string, unknown> | null {
  const call = tx._create.mock.calls[0];
  if (!call) return null;
  const data = (call[0] as { data: Record<string, unknown> }).data;
  const fin = data.financials as { create?: Record<string, unknown> } | undefined;
  return fin?.create ?? null;
}
