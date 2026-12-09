import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  lock: vi.fn(),
  logAction: vi.fn(),
}));

vi.mock("@/lib/advisory-lock", () => ({
  takeAdvisoryXactLock: (...args: unknown[]) => mocks.lock(...args),
}));
vi.mock("@/lib/audit", () => ({
  logAction: (...args: unknown[]) => mocks.logAction(...args),
}));

import type { MobileContext } from "@/lib/mobile/context";
import { addPtiPhoto } from "@/lib/pti-photo";

const actor: MobileContext = {
  orgId: "org-a",
  userId: "user-a",
  email: "driver@example.com",
  role: "driver",
  driverId: "driver-a",
};

function tx() {
  return {
    ptiInspection: {
      findFirst: vi.fn(async () => ({ status: "Completed" })),
    },
    ptiPhoto: {
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
      create: vi.fn(async () => ({
        id: "photo-a",
        sectionKey: "brakes",
        itemKey: "pads",
      })),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("addPtiPhoto audit receipt", () => {
  it("records a new driver evidence attachment in the same transaction", async () => {
    const db = tx();
    const result = await addPtiPhoto(
      actor,
      {
        inspectionId: "pti-a",
        sectionKey: "brakes",
        itemKey: "pads",
        clientMutationId: "mutation-a",
        fileKey: "pti/org-a/2026/08/photo.jpg",
      },
      db as never
    );

    expect(result).toEqual({
      ok: true,
      photo: { id: "photo-a", sectionKey: "brakes", itemKey: "pads" },
    });
    expect(mocks.logAction).toHaveBeenCalledWith(
      actor,
      {
        action: "pti.photo.attach",
        entityType: "PtiInspection",
        entityId: "pti-a",
        changes: {
          after: {
            photoId: "photo-a",
            sectionKey: "brakes",
            itemKey: "pads",
          },
        },
        route: "POST /api/mobile/v1/pti/photo",
      },
      db
    );
  });

  it("does not double-log an idempotent replay", async () => {
    const db = tx();
    db.ptiPhoto.findFirst.mockResolvedValueOnce({
      id: "photo-a",
      sectionKey: "brakes",
      itemKey: "pads",
    } as never);

    await expect(addPtiPhoto(
      actor,
      {
        inspectionId: "pti-a",
        sectionKey: "brakes",
        itemKey: "pads",
        clientMutationId: "mutation-a",
        fileKey: "pti/org-a/2026/08/replayed.jpg",
      },
      db as never
    )).resolves.toMatchObject({ ok: true, replayed: true });
    expect(db.ptiPhoto.create).not.toHaveBeenCalled();
    expect(mocks.logAction).not.toHaveBeenCalled();
  });
});
