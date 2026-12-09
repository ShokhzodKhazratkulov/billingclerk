import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));
vi.mock("@/components/kit/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

import { accidentsKeyRoot } from "./accident-key-root";
import { claimsKeyRoot } from "./claim-keys";
import { loadsKey } from "./load-keys";
import { inspectionKeyRoot } from "./use-inspections";
import {
  complianceDocsKeyRoot,
  complianceVersionsKeyRoot,
} from "./use-compliance-docs";
import {
  useArchiveAccident,
  useAttachPoliceReport,
  useCreateAccident,
  useSeedCargoClaims,
  useUpdateAccident,
} from "./use-accidents";

interface CapturedMutation {
  onSuccess?: (data?: unknown) => void;
  onSettled?: (data?: unknown, error?: Error | null) => Promise<void>;
}

beforeEach(() => {
  query.invalidateQueries.mockReset();
  query.invalidateQueries.mockResolvedValue(undefined);
});

const ID = "acc_1";

describe("accident cache coherence", () => {
  it.each([
    ["create", () => useCreateAccident()],
    ["update", () => useUpdateAccident(ID)],
    ["archive/restore", () => useArchiveAccident(ID)],
  ])("%s invalidates only the accident root after either outcome", async (_name, build) => {
    const mutation = build() as unknown as CapturedMutation;
    await mutation.onSettled?.({ accident: { id: ID } }, null);
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: accidentsKeyRoot }],
    ]);
  });

  it("seed invalidates accidents, then the exact shared claim cache family", async () => {
    const mutation = useSeedCargoClaims(ID) as unknown as CapturedMutation;
    await mutation.onSettled?.({}, null);
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: accidentsKeyRoot }],
      [{ queryKey: claimsKeyRoot }],
      [{ queryKey: loadsKey }],
      [{ queryKey: inspectionKeyRoot }],
    ]);
  });

  it("police report invalidates accidents, compliance slots, then version histories", async () => {
    const mutation = useAttachPoliceReport(ID) as unknown as CapturedMutation;
    await mutation.onSettled?.({}, null);
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: accidentsKeyRoot }],
      [{ queryKey: complianceDocsKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("refreshes an ambiguously failed police-report commit before retry", async () => {
    const mutation = useAttachPoliceReport(ID) as unknown as CapturedMutation;
    await mutation.onSettled?.(undefined, new Error("response lost after commit"));
    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: accidentsKeyRoot }],
      [{ queryKey: complianceDocsKeyRoot }],
      [{ queryKey: complianceVersionsKeyRoot }],
    ]);
  });

  it("awaits cache reconciliation before completing mutation settlement", async () => {
    const releases: Array<() => void> = [];
    query.invalidateQueries.mockImplementation(
      () => new Promise<void>((resolve) => releases.push(resolve))
    );
    const consumerSettled = vi.fn();
    const mutation = useUpdateAccident(ID, {
      onSettled: () => consumerSettled(),
    }) as unknown as CapturedMutation;

    const settlement = mutation.onSettled?.({}, null);
    expect(consumerSettled).not.toHaveBeenCalled();
    releases.forEach((release) => release());
    await settlement;
    expect(consumerSettled).toHaveBeenCalledOnce();
  });

  it("claim keys depend only on the zero-import accident root, not accident-keys", async () => {
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(new URL("./claim-keys.ts", import.meta.url), "utf8")
    );
    expect(source).toContain('from "./accident-key-root"');
    expect(source).not.toContain('from "./accident-keys"');
  });
});
