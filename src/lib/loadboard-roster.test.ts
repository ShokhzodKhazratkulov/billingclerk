import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const store = new Map<string, string>();
const findMany = vi.fn();
const auditCreate = vi.fn(async () => ({}));
const tx = {
  appConfig: {
    findUnique: vi.fn(async ({ where }: { where: { key: string } }) => {
      const value = store.get(where.key);
      return value === undefined ? null : { value };
    }),
    upsert: vi.fn(async ({ where, create, update }: {
      where: { key: string };
      create: { value: string };
      update: { value: string };
    }) => {
      store.set(where.key, store.has(where.key) ? update.value : create.value);
      return {};
    }),
  },
  driver: { findMany },
  auditLog: { create: auditCreate },
};

vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import {
  getLoadboardRoster,
  InvalidLoadboardRosterError,
  setLoadboardRoster,
} from "./loadboard-roster";

const actor = { orgId: "org-1", userId: "u1", email: "owner@example.com", role: "owner" };

beforeEach(() => {
  store.clear();
  vi.clearAllMocks();
  findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.map((id) => ({ id }))
  );
});

describe("loadboard roster persistence", () => {
  it("uses default-all semantics when the AppConfig row is absent", async () => {
    await expect(getLoadboardRoster("org-1")).resolves.toEqual({ driverIds: null });
  });

  it("round-trips a curated roster and audits the write in the transaction", async () => {
    await expect(setLoadboardRoster(actor, ["driver-b", "driver-a"])).resolves.toEqual({
      driverIds: ["driver-a", "driver-b"],
    });
    await expect(getLoadboardRoster("org-1")).resolves.toEqual({
      driverIds: ["driver-a", "driver-b"],
    });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "loadboard.roster.update", orgId: "org-1" }),
    }));
  });

  it("rejects a missing, inactive, or cross-org driver before persisting", async () => {
    findMany.mockResolvedValueOnce([{ id: "driver-a" }]);
    await expect(setLoadboardRoster(actor, ["driver-a", "other-org-driver"]))
      .rejects.toBeInstanceOf(InvalidLoadboardRosterError);
    expect(tx.appConfig.upsert).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });
});

