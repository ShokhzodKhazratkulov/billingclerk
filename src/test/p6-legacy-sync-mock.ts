import { vi } from "vitest";

export const syncLegacyLoadAggregateTx = vi.fn(async () => ({
  orderId: "p6o_load1",
  vehicleCount: 1,
  hasFinancials: true,
}));

export const deleteDraftLegacyLoadTx = vi.fn(async () => ({ ok: true }));
