import { DEFAULT_PTI_POLICY } from "@/lib/pti-policy-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PtiSettings, PtiSettingsPatch } from "@/lib/pti-settings-contract";

const mocks = vi.hoisted(() => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), requestJson: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: (options: unknown) => options, useQuery: vi.fn(),
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries, setQueryData: mocks.setQueryData }),
}));
vi.mock("./request-json", () => ({ requestJson: mocks.requestJson }));

import { ptiSettingsKey, useUpdatePtiSettings } from "./use-pti-settings";

interface Mutation {
  mutationFn: (patch: PtiSettingsPatch) => Promise<PtiSettings>;
  onSuccess: (settings: PtiSettings) => Promise<void>;
}

beforeEach(() => vi.clearAllMocks());

describe("PTI policy mutation and cache coherence", () => {
  it("sends a real PATCH and propagates the server refusal", async () => {
    mocks.requestJson.mockRejectedValue(new Error("Forbidden"));
    const mutation = useUpdatePtiSettings() as unknown as Mutation;
    await expect(mutation.mutationFn({ requireDefectPhoto: false })).rejects.toThrow("Forbidden");
    expect(mocks.requestJson).toHaveBeenCalledWith("/api/settings/pti", {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: '{"requireDefectPhoto":false}',
    });
  });

  it("updates every local policy reader and invalidates the saved setting", async () => {
    const settings: PtiSettings = { requireDefectPhoto: false, invalidKeys: [], policy: DEFAULT_PTI_POLICY };
    const mutation = useUpdatePtiSettings() as unknown as Mutation;
    await mutation.onSuccess(settings);
    expect(mocks.setQueryData).toHaveBeenCalledWith(ptiSettingsKey, settings);
    expect(mocks.invalidateQueries.mock.calls).toEqual([[{ queryKey: ptiSettingsKey }]]);
  });
});
