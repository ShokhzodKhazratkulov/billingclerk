import { describe, expect, it, vi } from "vitest";
import type { McpReadContext } from "./read-context";
import { readMcpCashInputs } from "./cash-position-read";

describe("readMcpCashInputs", () => {
  it("scopes every read explicitly to the bound organization", async () => {
    const loadFindMany = vi.fn().mockResolvedValue([]);
    const codFindMany = vi.fn().mockResolvedValue([]);
    const settlementFindMany = vi.fn().mockResolvedValue([]);
    const tripFindMany = vi.fn().mockResolvedValue([]);
    const context = {
      orgId: "org-1",
      db: {
        load: { findMany: loadFindMany },
        codCollection: { findMany: codFindMany },
        settlement: { findMany: settlementFindMany },
        trip: { findMany: tripFindMany },
      },
    } as unknown as McpReadContext;

    await expect(readMcpCashInputs(context)).resolves.toEqual({
      loads: [],
      codCollections: [],
      settlements: [],
      trips: [],
    });
    expect(loadFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: "org-1" } })
    );
    expect(codFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: "org-1" } })
    );
    expect(settlementFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: "org-1", status: "Finalized" },
      })
    );
    expect(tripFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orgId: "org-1",
          status: "Completed",
          settledOnSettlementId: null,
        },
      })
    );
  });
});
