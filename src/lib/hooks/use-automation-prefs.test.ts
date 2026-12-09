import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cancelQueries: vi.fn(),
  getQueryData: vi.fn(),
  setQueryData: vi.fn(),
  invalidateQueries: vi.fn(),
  requestJson: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({
    cancelQueries: mocks.cancelQueries,
    getQueryData: mocks.getQueryData,
    setQueryData: mocks.setQueryData,
    invalidateQueries: mocks.invalidateQueries,
  })),
}));
vi.mock("./request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import type { AutomationKey, AutomationPrefs } from "@/lib/automation-prefs-shared";
import {
  automationPrefsKey,
  useAutomationPrefs,
  useUpdateAutomationPref,
} from "./use-automation-prefs";

interface QueryOptions {
  queryKey: readonly unknown[];
  queryFn: () => Promise<AutomationPrefs>;
}

interface MutationOptions {
  mutationFn: (input: { key: AutomationKey; enabled: boolean }) => Promise<AutomationPrefs>;
  onMutate: (input: { key: AutomationKey; enabled: boolean }) => Promise<{ previous?: AutomationPrefs }>;
  onError: (error: Error, input: { key: AutomationKey; enabled: boolean }, context?: { previous?: AutomationPrefs }) => void;
  onSuccess: (prefs: AutomationPrefs) => void;
  onSettled: () => Promise<unknown>;
}

const current: AutomationPrefs = {
  reconAgent: true,
  verifyAgent: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cancelQueries.mockResolvedValue(undefined);
  mocks.invalidateQueries.mockResolvedValue(undefined);
});

describe("automation preference hooks", () => {
  it("reads the full preference set through the stable query key", async () => {
    mocks.requestJson.mockResolvedValue(current);
    const query = useAutomationPrefs() as unknown as QueryOptions;

    expect(query.queryKey).toEqual(automationPrefsKey);
    await expect(query.queryFn()).resolves.toEqual(current);
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/settings/automations");
  });

  it("optimistically updates one flag and sends the PATCH", async () => {
    mocks.getQueryData.mockReturnValue(current);
    mocks.requestJson.mockResolvedValue({ ...current, reconAgent: false });
    const mutation = useUpdateAutomationPref() as unknown as MutationOptions;

    await expect(mutation.onMutate({ key: "reconAgent", enabled: false })).resolves.toEqual({
      previous: current,
    });
    expect(mocks.cancelQueries).toHaveBeenCalledWith({ queryKey: automationPrefsKey });
    expect(mocks.setQueryData).toHaveBeenCalledWith(automationPrefsKey, {
      ...current,
      reconAgent: false,
    });

    await mutation.mutationFn({ key: "reconAgent", enabled: false });
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/settings/automations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "reconAgent", enabled: false }),
    });
  });

  it("rolls back failures, accepts the authoritative response, and revalidates", async () => {
    const mutation = useUpdateAutomationPref() as unknown as MutationOptions;
    const authoritative = { ...current, verifyAgent: true };

    mutation.onError(new Error("nope"), { key: "verifyAgent", enabled: true }, { previous: current });
    expect(mocks.setQueryData).toHaveBeenLastCalledWith(automationPrefsKey, current);

    mutation.onSuccess(authoritative);
    expect(mocks.setQueryData).toHaveBeenLastCalledWith(automationPrefsKey, authoritative);

    await mutation.onSettled();
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: automationPrefsKey });
  });
});
