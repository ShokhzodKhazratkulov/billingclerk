import { describe, expect, it } from "vitest";
import {
  canAttachLoadDocuments,
  canManageCustomerUpdates,
  canManageLoadInspections,
  canVoidLoadInspections,
} from "./load-drawer-permissions";

describe("load drawer permission mirrors", () => {
  it.each(["owner", "admin", "dispatcher"])("allows %s to attach documents", (role) => {
    expect(canAttachLoadDocuments(role)).toBe(true);
  });

  it.each(["accountant", "driver", "readonly", null, undefined])(
    "does not offer document attachment to %s",
    (role) => {
      expect(canAttachLoadDocuments(role)).toBe(false);
    }
  );

  it("keeps customer-update mutation controls aligned with the server roles", () => {
    expect(canManageCustomerUpdates("owner")).toBe(true);
    expect(canManageCustomerUpdates("dispatcher")).toBe(true);
    expect(canManageCustomerUpdates("accountant")).toBe(false);
  });

  it("allows accountants to manage but not void inspections", () => {
    expect(canManageLoadInspections("accountant")).toBe(true);
    expect(canVoidLoadInspections("accountant")).toBe(false);
  });

  it.each(["driver", "readonly", null, undefined])(
    "keeps inspection mutations read-only for %s",
    (role) => {
      expect(canManageLoadInspections(role)).toBe(false);
      expect(canVoidLoadInspections(role)).toBe(false);
    }
  );
});
