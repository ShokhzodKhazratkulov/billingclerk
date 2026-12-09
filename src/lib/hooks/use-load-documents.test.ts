import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: vi.fn((options: unknown) => options),
  useQuery: vi.fn(),
  useQueryClient: vi.fn(() => ({ invalidateQueries: query.invalidateQueries })),
}));

import { loadsKey } from "./load-keys";
import { loadDocumentsKey, useUploadLoadDocument } from "./use-load-documents";

interface CapturedMutation {
  onSuccess?: (
    data: { id: string; parsed: boolean; needsReview: boolean },
    variables: { loadId: string; file: File; kind: "ratecon" }
  ) => void;
}

beforeEach(() => query.invalidateQueries.mockClear());

describe("useUploadLoadDocument cache coherence", () => {
  it("invalidates the document list plus loadsKey invoice eligibility (C-4)", () => {
    const mutation = useUploadLoadDocument() as unknown as CapturedMutation;
    mutation.onSuccess?.(
      { id: "doc-1", parsed: false, needsReview: true },
      { loadId: "load-1", file: {} as File, kind: "ratecon" }
    );

    expect(query.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: loadDocumentsKey("load-1") }],
      [{ queryKey: loadsKey }],
    ]);
  });
});
