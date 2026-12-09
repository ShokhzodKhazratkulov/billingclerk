import { vi } from "vitest";

export const deleteDocument = vi.fn();
export const captureError = vi.fn();

vi.mock("@/lib/storage", () => ({
  deleteDocument: (...args: unknown[]) => deleteDocument(...args),
  isOrgNamespacedKey: (key: string, orgId: string, segment = "") =>
    key.startsWith(
      segment
        ? `documents/${segment}/${orgId}/`
        : `documents/${orgId}/`
    ),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

interface CursorRow {
  id: string;
  orgId: string;
  key: string;
  value: string;
  updatedAt: Date;
}

export const cursorRows: CursorRow[] = [];
export const receiptedKeys = new Set<string>();
export const roadsideReceiptedKeys = new Set<string>();
export const claimInvoiceReceiptedKeys = new Set<string>();
export const accidentReportReceiptedKeys = new Set<string>();
export const factorStampReceiptedKeys = new Set<string>();
let nextId = 1;

function matchesCursorWhere(
  row: CursorRow,
  where: Record<string, unknown>
): boolean {
  if (
    Array.isArray(where.OR) &&
    !(where.OR as Record<string, unknown>[]).some((clause) =>
      matchesCursorWhere(row, clause)
    )
  ) {
    return false;
  }
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.orgId !== undefined && row.orgId !== where.orgId) return false;
  if (typeof where.key === "string" && row.key !== where.key) return false;
  if (typeof where.value === "string" && row.value !== where.value) return false;
  if (where.key && typeof where.key === "object") {
    const startsWith = (where.key as { startsWith?: string }).startsWith;
    if (startsWith && !row.key.startsWith(startsWith)) return false;
  }
  if (where.updatedAt instanceof Date) {
    if (row.updatedAt.getTime() !== where.updatedAt.getTime()) return false;
  } else if (where.updatedAt && typeof where.updatedAt === "object") {
    const lt = (where.updatedAt as { lt?: Date }).lt;
    if (lt && row.updatedAt >= lt) return false;
  }
  return true;
}

export const tx = {
  agentCursor: {
    upsert: vi.fn(async (args: {
      where: { orgId_key: { orgId: string; key: string } };
      create: { orgId: string; key: string; value: string };
      update: { value: string };
    }) => {
      const target = cursorRows.find(
        (row) =>
          row.orgId === args.where.orgId_key.orgId &&
          row.key === args.where.orgId_key.key
      );
      if (target) {
        target.value = args.update.value;
        target.updatedAt = new Date();
        return target;
      }
      const created: CursorRow = {
        id: `cursor-${nextId++}`,
        ...args.create,
        updatedAt: new Date(),
      };
      cursorRows.push(created);
      return created;
    }),
    findMany: vi.fn(async (args: {
      where: Record<string, unknown>;
      take: number;
    }) =>
      cursorRows
        .filter((row) => matchesCursorWhere(row, args.where))
        .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
        .slice(0, args.take)
        .map(({ id, key, value, updatedAt }) => ({
          id,
          key,
          value,
          updatedAt: new Date(updatedAt),
        }))),
    deleteMany: vi.fn(async (args: { where: Record<string, unknown> }) => {
      let count = 0;
      for (let index = cursorRows.length - 1; index >= 0; index -= 1) {
        if (matchesCursorWhere(cursorRows[index], args.where)) {
          cursorRows.splice(index, 1);
          count += 1;
        }
      }
      return { count };
    }),
    updateMany: vi.fn(async (args: {
      where: Record<string, unknown>;
      data: { key?: string; updatedAt?: Date };
    }) => {
      const target = cursorRows.find((row) =>
        matchesCursorWhere(row, args.where)
      );
      if (!target) return { count: 0 };
      if (args.data.key !== undefined) target.key = args.data.key;
      target.updatedAt = args.data.updatedAt ?? new Date();
      return { count: 1 };
    }),
  },
  document: {
    findFirst: vi.fn(async (args: {
      where: { orgId: string; key: string };
    }) =>
      receiptedKeys.has(`${args.where.orgId}:${args.where.key}`)
        ? { id: "doc-1" }
        : null),
  },
  roadsideInspection: {
    findFirst: vi.fn(async (args: {
      where: { orgId: string; reportFileKey: string };
    }) =>
      roadsideReceiptedKeys.has(
        `${args.where.orgId}:${args.where.reportFileKey}`
      )
        ? { id: "roadside-1" }
        : null),
  },
  claimDamageLink: {
    findFirst: vi.fn(async (args: {
      where: { orgId: string; repairInvoiceFileKey: string };
    }) =>
      claimInvoiceReceiptedKeys.has(
        `${args.where.orgId}:${args.where.repairInvoiceFileKey}`
      )
        ? { id: "claim-link-1" }
        : null),
  },
  complianceDocVersion: {
    findFirst: vi.fn(async (args: {
      where: { orgId: string; fileKey: string };
    }) =>
      accidentReportReceiptedKeys.has(
        `${args.where.orgId}:${args.where.fileKey}`
      )
        ? { id: "compliance-version-1" }
        : null),
  },
  factor: {
    findFirst: vi.fn(async (args: {
      where: { orgId: string; noaStampFileKey: string };
    }) =>
      factorStampReceiptedKeys.has(
        `${args.where.orgId}:${args.where.noaStampFileKey}`
      )
        ? { id: "factor-1" }
        : null),
  },
};

vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(
    (_orgId: string, callback: (transaction: typeof tx) => unknown) =>
      callback(tx)
  ),
}));

export const ORG_ID = "org-a";
export const OBJECT_KEY = "documents/org-a/2026/08/source.pdf";
export const ROADSIDE_KEY =
  "documents/roadside-reports/org-a/2026/08/report.pdf";
export const CLAIM_INVOICE_KEY =
  "documents/claims/org-a/2026/08/repair-invoice.pdf";
export const ACCIDENT_REPORT_KEY =
  "documents/compliance-docs/org-a/2026/08/accident-report.pdf";
export const FACTOR_STAMP_KEY =
  "documents/factors/org-a/2026/08/factor-noa-stamp.png";
export const SHA256 = "a".repeat(64);
export const STALE_NOW = new Date("2026-08-14T18:00:00.000Z");
export const OLD = new Date("2026-08-14T17:00:00.000Z");

export function makeStale(): void {
  for (const row of cursorRows) row.updatedAt = OLD;
}

export function resetStorageWriteIntentFixture(): void {
  vi.clearAllMocks();
  cursorRows.length = 0;
  receiptedKeys.clear();
  roadsideReceiptedKeys.clear();
  claimInvoiceReceiptedKeys.clear();
  accidentReportReceiptedKeys.clear();
  factorStampReceiptedKeys.clear();
  nextId = 1;
  deleteDocument.mockResolvedValue(undefined);
}
