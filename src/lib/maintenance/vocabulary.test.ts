import { describe, expect, it } from "vitest";
import { availableWorkOrderActions, actionFor } from "./actions";
import { WORK_ORDER_STATUSES, formatWorkOrderNumber, nextWorkOrderStatus, WORK_ORDER_NUMBER_PATTERN, workOrderMutable } from "./vocabulary";
import { SERVICE_CATALOG, SERVICE_KEYS, isServiceKey, serviceLabel } from "./service-catalog";

describe("work-order transitions (the ONE table)", () => {
  it("Open → InProgress → Completed; Completed → reopen → InProgress; live → Voided; nothing leaves Voided", () => {
    expect(nextWorkOrderStatus("Open", "start")).toBe("InProgress");
    expect(nextWorkOrderStatus("Open", "complete")).toBe("Completed");
    expect(nextWorkOrderStatus("InProgress", "complete")).toBe("Completed");
    expect(nextWorkOrderStatus("Completed", "reopen")).toBe("InProgress");
    expect(nextWorkOrderStatus("Open", "void")).toBe("Voided");
    expect(nextWorkOrderStatus("Completed", "void")).toBeNull();
    expect(nextWorkOrderStatus("Voided", "reopen")).toBeNull();
    expect(nextWorkOrderStatus("Voided", "start")).toBeNull();
    expect(nextWorkOrderStatus("InProgress", "start")).toBeNull();
  });
  it("lines and the header are mutable only while live", () => {
    expect(WORK_ORDER_STATUSES.filter(workOrderMutable)).toEqual(["Open", "InProgress"]);
  });
  it("numbers are WO-00001 style and match the DB pattern", () => {
    expect(formatWorkOrderNumber(1)).toBe("WO-00001");
    expect(formatWorkOrderNumber(123456)).toBe("WO-123456");
    expect(WORK_ORDER_NUMBER_PATTERN.test("WO-00014")).toBe(true);
    expect(WORK_ORDER_NUMBER_PATTERN.test("WO-14")).toBe(false);
  });
});

describe("drawer action mirror", () => {
  it("void/reopen are admin-only; start/complete need a manage role; an unknown role gets nothing", () => {
    const admin = availableWorkOrderActions({ status: "Open", role: "admin" });
    expect(actionFor(admin, "start").enabled).toBe(true);
    expect(actionFor(admin, "void").enabled).toBe(true);
    expect(actionFor(admin, "reopen").enabled).toBe(false);
    const dispatcher = availableWorkOrderActions({ status: "Open", role: "dispatcher" });
    expect(actionFor(dispatcher, "complete").enabled).toBe(true);
    expect(actionFor(dispatcher, "void")).toMatchObject({ enabled: false, reason: "Admin only" });
    const readonly = availableWorkOrderActions({ status: "Completed", role: "readonly" });
    expect(readonly.every((a) => !a.enabled)).toBe(true);
    expect(actionFor(availableWorkOrderActions({ status: "Completed", role: "owner" }), "reopen").enabled).toBe(true);
  });
});

describe("service catalog", () => {
  it("keys are unique, every group has an Other, labels resolve", () => {
    expect(new Set(SERVICE_KEYS).size).toBe(SERVICE_KEYS.length);
    for (const group of SERVICE_CATALOG) expect(group.services.some((s) => s.key.endsWith(".other")), group.key).toBe(true);
    expect(isServiceKey("brakes.pads-shoes")).toBe(true);
    expect(isServiceKey("brakes.pads")).toBe(false);
    expect(serviceLabel("carhaul.winch")).toBe("Car-haul deck & hydraulics · Winch");
    expect(serviceLabel("gone.key")).toBe("gone.key");
    expect(serviceLabel(null)).toBe("—");
  });
});
