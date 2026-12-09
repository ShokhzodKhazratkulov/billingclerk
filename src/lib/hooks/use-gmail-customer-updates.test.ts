import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJson: vi.fn(),
  invalidateQueries: vi.fn(),
  setQueryData: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: vi.fn((options: unknown) => options),
  useMutation: vi.fn((options: unknown) => options),
  useQueryClient: vi.fn(() => ({
    invalidateQueries: mocks.invalidateQueries,
    setQueryData: mocks.setQueryData,
  })),
}));

vi.mock("@/lib/hooks/request-json", () => ({
  requestJson: (...args: unknown[]) => mocks.requestJson(...args),
}));

import {
  gmailCustomerUpdatesKey,
  useGmailCustomerUpdates,
  useResolveGmailCustomerUpdate,
  useSaveGmailCustomerUpdates,
  type GmailCustomerUpdatePolicyInput,
  type GmailCustomerUpdateResolutionInput,
} from "@/lib/hooks/use-gmail-customer-updates";
import type {
  GmailCustomerUpdatePolicyDto,
  GmailCustomerUpdateWorkspaceDto,
} from "@/lib/gmail/customer-update-types";

interface QueryOptions<T> {
  queryKey: readonly unknown[];
  queryFn: () => Promise<T>;
  enabled: boolean;
  retry: boolean;
}

interface MutationOptions<TInput, TResult> {
  mutationFn: (input: TInput) => Promise<TResult>;
  onSuccess: (result: TResult, input: TInput) => void;
}

const policy = {
  id: "policy-a",
  loadId: "load-a",
  gmailConnectionId: "conn-a",
  enabled: true,
  toAddresses: ["broker@test.example"],
  ccAddresses: [],
  intervalMinutes: 120,
  inTransitOnly: true,
  suppressWhenDelayed: true,
  includeLatestGps: true,
  attachRateConfirmations: false,
  nextRunAt: "2026-07-19T14:00:00.000Z",
  attentionCode: null,
  attentionAt: null,
  settingsVersion: 2,
  updatedAt: "2026-07-19T12:00:00.000Z",
} satisfies GmailCustomerUpdatePolicyDto;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestJson.mockResolvedValue({});
});

describe("Gmail customer update hooks", () => {
  it("lazily reads an encoded load workspace without retrying access denials", async () => {
    const workspace = useGmailCustomerUpdates(
      "load/with space",
      false
    ) as unknown as QueryOptions<GmailCustomerUpdateWorkspaceDto>;

    expect(workspace.queryKey).toEqual(
      gmailCustomerUpdatesKey("load/with space")
    );
    expect(workspace.enabled).toBe(false);
    expect(workspace.retry).toBe(false);
    await workspace.queryFn();
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/loads/load%2Fwith%20space/customer-updates"
    );
  });

  it("saves the exact policy contract and refreshes delivery history", async () => {
    mocks.requestJson.mockResolvedValueOnce({ policy });
    const mutation =
      useSaveGmailCustomerUpdates("load-a") as unknown as MutationOptions<
        GmailCustomerUpdatePolicyInput,
        { policy: GmailCustomerUpdatePolicyDto }
      >;
    const input: GmailCustomerUpdatePolicyInput = {
      gmailConnectionId: "conn-a",
      enabled: true,
      toAddresses: ["broker@test.example"],
      ccAddresses: ["ops@test.example"],
      intervalMinutes: 120,
      inTransitOnly: true,
      suppressWhenDelayed: true,
      includeLatestGps: true,
      attachRateConfirmations: false,
      settingsVersion: 1,
    };

    const result = await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/loads/load-a/customer-updates",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
    mutation.onSuccess(result, input);
    expect(mocks.setQueryData).toHaveBeenCalledWith(
      gmailCustomerUpdatesKey("load-a"),
      expect.any(Function)
    );
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({
      queryKey: gmailCustomerUpdatesKey("load-a"),
    });
  });

  it("posts explicit Unknown resolution and replaces the cached workspace", async () => {
    const workspace = { policy, deliveries: [] };
    mocks.requestJson.mockResolvedValueOnce(workspace);
    const mutation =
      useResolveGmailCustomerUpdate("load-a") as unknown as MutationOptions<
        GmailCustomerUpdateResolutionInput,
        GmailCustomerUpdateWorkspaceDto
      >;
    const input: GmailCustomerUpdateResolutionInput = {
      deliveryId: "delivery-a",
      action: "retry-anyway",
    };

    const result = await mutation.mutationFn(input);
    expect(mocks.requestJson).toHaveBeenCalledWith(
      "/api/loads/load-a/customer-updates/resolve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }
    );
    mutation.onSuccess(result, input);
    expect(mocks.setQueryData).toHaveBeenCalledWith(
      gmailCustomerUpdatesKey("load-a"),
      workspace
    );
  });
});
