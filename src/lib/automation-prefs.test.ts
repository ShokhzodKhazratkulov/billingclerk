import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  withOrg: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  upsert: vi.fn(),
  rows: new Map<string, string>(),
}));

const tx = { appConfig: { findUnique: mocks.findUnique, findMany: mocks.findMany, upsert: mocks.upsert } };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => mocks.withOrg(...args) }));

import {
  AUTOMATION_KEYS,
  automationEnabled,
  getAutomationPrefs,
  setAutomation,
} from "./automation-prefs";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows.clear();
  mocks.withOrg.mockImplementation((_orgId: string, fn: (client: typeof tx) => unknown) => fn(tx));
  mocks.findUnique.mockImplementation(({ where }: { where: { key: string } }) => {
    const value = mocks.rows.get(where.key);
    return value === undefined ? null : { value };
  });
  mocks.findMany.mockImplementation(({ where }: { where: { key: { in: string[] } } }) =>
    where.key.in.flatMap((key) => {
      const value = mocks.rows.get(key);
      return value === undefined ? [] : [{ key, value }];
    })
  );
  mocks.upsert.mockImplementation(({ create, update }: { create: { key: string; value: string }; update: { value: string } }) => {
    mocks.rows.set(create.key, update.value);
    return { ...create, value: update.value };
  });
});

describe("automation preferences", () => {
  it("defaults both live billing checks ON with one aggregate transaction/query", async () => {
    await expect(getAutomationPrefs("org-a")).resolves.toEqual({
      reconAgent: true,
      verifyAgent: true,
    });
    expect(AUTOMATION_KEYS).toHaveLength(2);
    expect(mocks.withOrg).toHaveBeenCalledTimes(1);
    expect(mocks.withOrg).toHaveBeenCalledWith("org-a", expect.any(Function));
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
  });

  it("treats only explicit off as disabled", async () => {
    mocks.rows.set("automation_recon_agent:org-a", "off");
    mocks.rows.set("automation_verify_agent:org-a", "on");
    await expect(getAutomationPrefs("org-a")).resolves.toMatchObject({
      reconAgent: false,
      verifyAgent: true,
    });
  });

  it("round-trips a write and marks AppConfig as non-secret", async () => {
    await setAutomation("org-a", "reconAgent", false);
    await expect(automationEnabled("org-a", "reconAgent")).resolves.toBe(false);
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: "automation_recon_agent:org-a" },
      create: expect.objectContaining({
        key: "automation_recon_agent:org-a",
        value: "off",
        isSecret: false,
      }),
      update: expect.objectContaining({ value: "off" }),
    }));
  });

  it("uses a supplied org transaction instead of opening a second one", async () => {
    await setAutomation("org-a", "verifyAgent", true, tx as never);
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
  });

  it("can aggregate through a caller's existing transaction", async () => {
    await expect(getAutomationPrefs("org-a", tx as never)).resolves.toEqual({
      reconAgent: true,
      verifyAgent: true,
    });
    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
  });

  it("cannot read or overwrite another org's derived keys", async () => {
    mocks.rows.set("automation_recon_agent:org-b", "on");
    await expect(automationEnabled("org-a", "reconAgent")).resolves.toBe(true);
    await expect(getAutomationPrefs("org-a")).resolves.toEqual({
      reconAgent: true,
      verifyAgent: true,
    });
    await setAutomation("org-a", "reconAgent", false);
    expect(mocks.rows.get("automation_recon_agent:org-b")).toBe("on");
    expect(mocks.rows.get("automation_recon_agent:org-a")).toBe("off");
  });
});
