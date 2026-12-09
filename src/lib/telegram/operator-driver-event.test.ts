import { beforeEach, describe, expect, it, vi } from "vitest";

const withOrg = vi.fn();
const notifyOperator = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/with-org", () => ({ withOrg: (...args: unknown[]) => withOrg(...args) }));
vi.mock("@/lib/telegram/notify-operator", () => ({
  notifyOperator: (...args: unknown[]) => notifyOperator(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));

import { notifyOperatorDriverEvent } from "./operator-driver-event";

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.test";
  notifyOperator.mockResolvedValue(undefined);
});

describe("notifyOperatorDriverEvent", () => {
  it("includes escaped order, driver, event, and a deep link", async () => {
    withOrg.mockImplementation((_orgId: string, fn: (tx: unknown) => unknown) =>
      fn({
        load: {
          findFirst: vi.fn().mockResolvedValue({
            loadNumber: "A<&-12",
            driverAssigned: null,
            driver: { name: "D&D <Team>" },
          }),
        },
      })
    );

    await notifyOperatorDriverEvent("org_1", "load/a b", "Delay reported", "Road <closed>");

    expect(notifyOperator).toHaveBeenCalledWith(
      expect.stringContaining("Order #A&lt;&amp;-12 · Driver: D&amp;D &lt;Team&gt;")
    );
    expect(notifyOperator).toHaveBeenCalledWith(
      expect.stringContaining("https://app.example.test/dispatch?load=load%2Fa%20b")
    );
    expect(notifyOperator).toHaveBeenCalledWith(expect.stringContaining("Delay reported"));
    expect(notifyOperator).toHaveBeenCalledWith(expect.stringContaining("Road &lt;closed&gt;"));
  });

  it("is total when the post-commit context lookup fails", async () => {
    withOrg.mockRejectedValue(new Error("database unavailable"));

    await expect(
      notifyOperatorDriverEvent("org_1", "load_1", "Location check-in")
    ).resolves.toBeUndefined();

    expect(notifyOperator).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "telegram.notifyOperatorDriverEvent" })
    );
  });
});
