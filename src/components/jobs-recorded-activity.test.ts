import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const activityHook = vi.hoisted(() => ({
  result: {
    data: { pages: [{ activity: [] as unknown[], days: 30, limit: 100, hasMore: false, nextCursor: null as string | null }] },
    isLoading: false,
    error: null as Error | null,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
  },
  calls: [] as Array<{ days: string; enabled?: boolean }>,
}));

vi.mock("@/lib/hooks/use-jobs", () => ({
  JOB_ACTIVITY_DAY_FILTERS: ["7", "30", "90", "365", "all"],
  useJobsActivity: (days: string, enabled?: boolean) => {
    activityHook.calls.push({ days, enabled });
    return activityHook.result;
  },
}));

vi.mock("@/lib/hooks/use-url-state", () => ({
  enumCodec: (allowed: readonly string[]) => ({
    encode: (value: string) => value,
    decode: (value: string) => (allowed.includes(value) ? value : null),
  }),
  useUrlState: vi.fn(),
}));

import { JobsRecordedActivity } from "@/components/jobs-recorded-activity";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-12T12:00:00.000Z"));
  activityHook.calls = [];
  activityHook.result = {
    data: { pages: [{ activity: [], days: 30, limit: 100, hasMore: false, nextCursor: null }] },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    fetchNextPage: vi.fn(),
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
  };
});

describe("JobsRecordedActivity", () => {
  it("renders recorded events with a defensive summary instead of raw JSON", () => {
    activityHook.result.data = { pages: [{
      days: 30,
      limit: 100,
      hasMore: false,
      nextCursor: null,
      activity: [{
        id: "a1",
        action: "load.update",
        entityType: "Load",
        entityId: "load1",
        userEmail: "ops@example.com",
        role: "dispatcher",
        summary: "status: Pending → Delivered, nested: updated → updated",
        route: "PATCH /api/loads",
        createdAt: "2026-08-12T11:58:00.000Z",
      }],
    }] };

    const html = renderToStaticMarkup(React.createElement(JobsRecordedActivity));
    expect(activityHook.calls[0]).toEqual({ days: "30", enabled: undefined });
    expect(html).toContain("Recorded activity");
    expect(html).toContain("365 days");
    expect(html).toContain("All activity");
    expect(html).toContain("load.update");
    expect(html).toContain("Load · load1");
    expect(html).toContain("ops@example.com · dispatcher");
    expect(html).toContain("2m ago");
    expect(html).toContain("status: Pending → Delivered");
    expect(html).toContain("nested: updated → updated");
    expect(html).toContain('href="/dispatch?load=load1"');
    expect(html).toContain("Open load");
    expect(html).not.toContain("secretToken");
    expect(html).not.toContain("{&quot;");
  });

  it("links exact and surface-only entities without inventing unknown routes", () => {
    activityHook.result.data = { pages: [{
      days: 30,
      limit: 100,
      hasMore: false,
      nextCursor: null,
      activity: [
        {
          id: "a1", action: "customer.update", entityType: "Customer", entityId: "customer/a",
          userEmail: null, role: null, summary: null, route: null, createdAt: "2026-08-12T11:58:00.000Z",
        },
        {
          id: "a2", action: "gmail.sync.manual", entityType: "GmailConnection", entityId: "gmail1",
          userEmail: null, role: null, summary: null, route: null, createdAt: "2026-08-12T11:57:00.000Z",
        },
        {
          id: "a3", action: "unknown.update", entityType: "UnknownThing", entityId: "unknown1",
          userEmail: null, role: null, summary: null, route: null, createdAt: "2026-08-12T11:56:00.000Z",
        },
      ],
    }] };

    const html = renderToStaticMarkup(React.createElement(JobsRecordedActivity));
    expect(html).toContain('href="/customers?contact=customer%2Fa"');
    expect(html).toContain("Open contact");
    expect(html).toContain('href="/emails"');
    expect(html).toContain("Open Emails");
    expect(html).not.toContain("/unknown");
  });

  it("renders the loading, error, and empty states", () => {
    activityHook.result.isLoading = true;
    expect(renderToStaticMarkup(React.createElement(JobsRecordedActivity))).toContain("Loading data");

    activityHook.result.isLoading = false;
    activityHook.result.error = new Error("Nope");
    expect(renderToStaticMarkup(React.createElement(JobsRecordedActivity))).toContain("Couldn&#x27;t load data");
    expect(renderToStaticMarkup(React.createElement(JobsRecordedActivity))).toContain("Nope");

    activityHook.result.error = null;
    activityHook.result.data = {
      pages: [{ activity: [], days: 30, limit: 100, hasMore: false, nextCursor: null }],
    };
    const empty = renderToStaticMarkup(React.createElement(JobsRecordedActivity));
    expect(empty).toContain("No recorded activity in the last 30 days.");
  });

  it("offers an explicit older-page control while a cursor remains", () => {
    activityHook.result.data = { pages: [{
      days: 30,
      limit: 100,
      hasMore: true,
      nextCursor: "cursor-2",
      activity: [{
        id: "a1",
        action: "load.update",
        entityType: "Load",
        entityId: "load1",
        userEmail: null,
        role: null,
        summary: null,
        route: null,
        createdAt: "2026-08-12T11:58:00.000Z",
      }],
    }] };
    activityHook.result.hasNextPage = true;
    expect(renderToStaticMarkup(React.createElement(JobsRecordedActivity))).toContain("Load older activity");
  });
});
