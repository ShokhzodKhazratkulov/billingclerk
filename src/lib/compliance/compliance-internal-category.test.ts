import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  addVersionToSlot,
  archiveSlot,
  restoreSlot,
  upsertSlotAndVersion,
  validateComplianceShape,
} from "./write";

const expected = {
  ok: false,
  refusal: {
    code: "category-internal",
    status: 422,
    detail: { route: "/api/safety/accidents/[id]/police-report" },
  },
};

describe("internal compliance category writer gate", () => {
  it("refuses at the pure pre-storage gate unless the owning route opts in", () => {
    expect(
      validateComplianceShape("Org", "AccidentReport", {})
    ).toEqual(expected);
    expect(
      validateComplianceShape("Org", "AccidentReport", {}, {
        allowInternal: true,
      })
    ).toEqual({ ok: true, docClass: "Filing" });
  });

  it("refuses the generic fresh-slot writer before touching the transaction", async () => {
    const tx = {};
    await expect(
      upsertSlotAndVersion(tx as never, "org_1", {
        subject: { type: "Org" },
        category: "AccidentReport",
        fields: {},
        fileKey: "documents/compliance-docs/org_1/report.pdf",
        recordedByEmail: "admin@example.com",
      })
    ).resolves.toEqual(expected);
  });

  it("refuses the generic known-slot writer", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [
        { id: "doc_1", subjectType: "Org", category: "AccidentReport" },
      ]),
    };
    await expect(
      addVersionToSlot(tx as never, "org_1", {
        docId: "doc_1",
        fields: {},
        fileKey: null,
        recordedByEmail: "admin@example.com",
      })
    ).resolves.toEqual(expected);
  });

  it.each([
    ["archive", archiveSlot, null],
    ["restore", restoreSlot, new Date("2026-08-30T00:00:00Z")],
  ] as const)("refuses generic %s without mutating the slot", async (_name, writer, archivedAt) => {
    const updateMany = vi.fn();
    const tx = {
      complianceDoc: {
        findFirst: vi.fn(async () => ({
          subjectType: "Org",
          category: "AccidentReport",
          archivedAt,
        })),
        updateMany,
      },
    };
    await expect(writer(tx as never, "org_1", "doc_1")).resolves.toEqual(expected);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
