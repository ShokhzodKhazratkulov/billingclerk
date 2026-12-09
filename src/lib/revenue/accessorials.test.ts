import { describe, expect, it, vi } from "vitest";
import { MoneyError } from "@/lib/money";
import {
  AccessorialError,
  approvedInvoiceAccessorials,
  createLoadAccessorial,
  mutateLoadAccessorial,
  parseAccessorialAmount,
} from "./accessorials";

describe("parseAccessorialAmount", () => {
  it.each(["$150.00", "150,00", "", null])("refuses hostile or absent input %j", (value) => {
    expect(() => parseAccessorialAmount(value)).toThrow(MoneyError);
  });

  it("routes a complete dollars string through the cents authority", () => {
    expect(parseAccessorialAmount("150.25")).toBe(15_025);
    expect(parseAccessorialAmount(150.25)).toBe(15_025);
  });
});

function financialLoad() {
  return {
    id: "load-1",
    orderId: null,
    financials: { id: "fin-1", invoiceStatus: "Pending", invoiceNumber: null },
    order: null,
  };
}

describe("accessorial approval boundary", () => {
  it("a non-approved accessorial cannot reach an invoice even if the client sends billable:true", async () => {
    const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "acc-1",
      loadId: "load-1",
      vehicleId: null,
      kind: data.kind as string,
      amountCents: data.amountCents as number,
      billable: data.billable as boolean,
      brokerApproved: data.brokerApproved as boolean,
      approvalReference: null,
      notes: null,
      voidedAt: null,
      createdAt: new Date("2026-09-01T00:00:00Z"),
      updatedAt: new Date("2026-09-01T00:00:00Z"),
    }));
    const findMany = vi.fn(async (args: { where: Record<string, unknown> }) => {
      expect(args.where).toMatchObject({
        voidedAt: null,
        billable: true,
        brokerApproved: true,
      });
      return [];
    });
    const tx = {
      load: { findFirst: vi.fn(async () => financialLoad()) },
      loadAccessorial: { create, findMany },
      vehicle: { findFirst: vi.fn() },
    };

    const created = await createLoadAccessorial(
      tx as never,
      "org-1",
      "load-1",
      {
        kind: "detention",
        amount: "250.00",
        billable: true,
        // Deliberately hostile extra client field; create never consumes it.
        brokerApproved: true,
      } as never,
    );
    expect(created.billable).toBe(true);
    expect(created.brokerApproved).toBe(false);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ brokerApproved: false, approvalReference: null }),
    }));

    const lines = await approvedInvoiceAccessorials(tx as never, "org-1", "load-1");
    expect(lines).toEqual([]);
  });

  it("requires a privileged role and written reference to approve", async () => {
    const existing = {
      id: "acc-1",
      orgId: "org-1",
      loadId: "load-1",
      vehicleId: null,
      kind: "detention",
      amountCents: 25_000,
      billable: true,
      brokerApproved: false,
      approvalReference: null,
      notes: null,
      voidedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const tx = {
      load: { findFirst: vi.fn(async () => financialLoad()) },
      loadAccessorial: {
        findFirst: vi.fn(async () => existing),
        update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          ...existing,
          ...data,
          updatedAt: new Date(),
        })),
      },
    };

    await expect(mutateLoadAccessorial(
      tx as never,
      "org-1",
      "load-1",
      "dispatcher",
      { action: "approve", accessorialId: "acc-1", approvalReference: "broker email" },
    )).rejects.toMatchObject({ reason: "approval_forbidden" } satisfies Partial<AccessorialError>);

    await expect(mutateLoadAccessorial(
      tx as never,
      "org-1",
      "load-1",
      "accountant",
      { action: "approve", accessorialId: "acc-1", approvalReference: "   " },
    )).rejects.toMatchObject({ reason: "invalid_input" } satisfies Partial<AccessorialError>);
  });

  it("keeps revoke privileged and clears stale approval after a money edit", async () => {
    const existing = {
      id: "acc-1",
      orgId: "org-1",
      loadId: "load-1",
      vehicleId: null,
      kind: "detention",
      amountCents: 25_000,
      billable: true,
      brokerApproved: true,
      approvalReference: "broker email",
      notes: null,
      voidedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      ...existing,
      ...data,
      updatedAt: new Date(),
    }));
    const tx = {
      load: { findFirst: vi.fn(async () => financialLoad()) },
      loadAccessorial: { findFirst: vi.fn(async () => existing), update },
    };

    await expect(mutateLoadAccessorial(
      tx as never,
      "org-1",
      "load-1",
      "dispatcher",
      { action: "revoke-approval", accessorialId: "acc-1" },
    )).rejects.toMatchObject({ reason: "approval_forbidden" } satisfies Partial<AccessorialError>);

    const changed = await mutateLoadAccessorial(
      tx as never,
      "org-1",
      "load-1",
      "accountant",
      { action: "update", accessorialId: "acc-1", amount: "300.00" },
    );
    expect(changed).toMatchObject({
      amountCents: 30_000,
      brokerApproved: false,
      approvalReference: null,
    });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        amountCents: 30_000,
        brokerApproved: false,
        approvalReference: null,
      }),
    }));
  });
});
