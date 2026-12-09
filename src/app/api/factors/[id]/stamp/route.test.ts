import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const actor = { orgId: "org_1", role: "admin", email: "a@example.com", userId: "u_1" };
  const tx = { factor: { findFirst: vi.fn() } };
  return {
    actor,
    tx,
    requireRole: vi.fn(async () => actor),
    withOrg: vi.fn(async (_orgId: string, fn: (client: { factor: { findFirst: ReturnType<typeof vi.fn> } }) => unknown) => fn(tx)),
    putDocument: vi.fn(),
    createStorageWriteIntent: vi.fn(),
  };
});

vi.mock("@/lib/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn() }));
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));
vi.mock("@/lib/storage", () => ({
  isStorageConfigured: vi.fn(() => true),
  createDocumentKey: vi.fn(),
  putDocument: mocks.putDocument,
  deleteDocument: vi.fn(),
  getDocumentUrl: vi.fn(),
}));
vi.mock("@/lib/storage-write-intent", () => ({
  createStorageWriteIntent: mocks.createStorageWriteIntent,
  createStorageCleanupIntentInTx: vi.fn(),
  resolveStorageWriteIntentInTx: vi.fn(),
}));
vi.mock("@/lib/factoring/stamp-write", () => ({ setFactorStamp: vi.fn() }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tx.factor.findFirst.mockResolvedValue({ id: "factor_1", archivedAt: null });
});

describe("POST /api/factors/[id]/stamp pointer boundary", () => {
  it.each(["fileKey", "noaStampFileKey"])(
    "refuses client-supplied %s before storage dispatch",
    async (pointerField) => {
      const form = new FormData();
      form.set("file", new File([new Uint8Array([1, 2, 3])], "stamp.png", { type: "image/png" }));
      form.set(pointerField, "documents/factors/org_other/private.png");
      const response = await POST(
        new NextRequest("http://local/api/factors/factor_1/stamp", {
          method: "POST",
          body: form,
        }),
        { params: Promise.resolve({ id: "factor_1" }) },
      );
      expect(response.status).toBe(400);
      expect(mocks.createStorageWriteIntent).not.toHaveBeenCalled();
      expect(mocks.putDocument).not.toHaveBeenCalled();
    },
  );
});
