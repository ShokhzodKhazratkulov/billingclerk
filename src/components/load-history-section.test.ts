import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => ({
  options: null as null | { enabled: boolean; queryKey: readonly unknown[]; queryFn: () => Promise<unknown> },
  result: { data: undefined as unknown, isLoading: false, isError: false, refetch: vi.fn() },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: typeof query.options) => {
    query.options = options;
    return query.result;
  },
}));

import {
  LoadHistorySection,
  focusHistoryTarget,
  readLoadHistory,
  relativeTime,
  summarizeAuditChanges,
} from "@/components/load-history-section";

beforeEach(() => {
  query.options = null;
  query.result = { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
  vi.unstubAllGlobals();
});

describe("LoadHistorySection", () => {
  it("keeps the audit request disabled until the section opens", () => {
    renderToStaticMarkup(React.createElement(LoadHistorySection, { loadId: "load1" }));
    expect(query.options?.enabled).toBe(false);
    expect(query.options?.queryKey).toEqual(["audit", "load", "load1", null]);

    renderToStaticMarkup(React.createElement(LoadHistorySection, {
      loadId: "load1",
      financialsId: "fin1",
      autoOpen: true,
    }));
    expect(query.options?.enabled).toBe(true);
  });

  it("renders who, role, when, and a before-to-after status change", () => {
    query.result.data = [{
      id: "audit1",
      action: "load.update",
      userEmail: "ops@example.com",
      role: "dispatcher",
      createdAt: new Date(Date.now() - 120_000).toISOString(),
      changes: JSON.stringify({
        before: { invoiceStatus: "Sent" },
        after: { invoiceStatus: "Paid" },
      }),
    }];
    const html = renderToStaticMarkup(React.createElement(LoadHistorySection, {
      loadId: "load1",
      autoOpen: true,
    }));
    expect(html).toContain("load.update");
    expect(html).toContain("ops@example.com · dispatcher");
    expect(html).toContain("2m ago");
    expect(html).toContain("invoiceStatus: Sent → Paid");
  });
});

describe("load history helpers", () => {
  it("merges Load and Financials audit reads newest-first through the existing API", async () => {
    const duplicate = { id: "legacy", createdAt: "2026-07-13T00:00:00.000Z" };
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [{ id: "load", createdAt: "2026-07-14T00:00:00.000Z" }] })
      .mockResolvedValueOnce({ ok: true, json: async () => [duplicate] })
      .mockResolvedValueOnce({ ok: true, json: async () => [{ id: "fin", createdAt: "2026-07-15T00:00:00.000Z" }, duplicate] });
    vi.stubGlobal("fetch", fetch);
    await expect(readLoadHistory("load/1", "fin 1")).resolves.toMatchObject([
      { id: "fin" },
      { id: "load" },
      { id: "legacy" },
    ]);
    expect(fetch).toHaveBeenNthCalledWith(1, "/api/audit?entityType=Load&entityId=load%2F1");
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/audit?entityType=Financials&entityId=load%2F1");
    expect(fetch).toHaveBeenNthCalledWith(3, "/api/audit?entityType=Financials&entityId=fin%201");
  });

  it("summarizes one-sided invoice creation and retains a void reason", () => {
    expect(summarizeAuditChanges(JSON.stringify({
      after: { invoiceStatus: "Invoiced", invoiceNumber: "INV-42" },
    }))).toContain("invoiceStatus: — → Invoiced");
    expect(summarizeAuditChanges(JSON.stringify({
      reason: "Wrong rate",
      before: { invoiceStatus: "Sent" },
      after: { invoiceStatus: "Pending" },
    }))).toBe("invoiceStatus: Sent → Pending · Reason: Wrong rate");
  });

  it("formats deterministic relative time", () => {
    expect(relativeTime("2026-07-15T12:00:00.000Z", Date.parse("2026-07-15T14:00:00.000Z"))).toBe("2h ago");
  });

  it("scrolls and focuses the expanded History control for keyboard users", () => {
    const scrollIntoView = vi.fn();
    const focus = vi.fn();
    focusHistoryTarget({ scrollIntoView } as never, { focus } as never);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
