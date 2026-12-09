import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  me: { role: "accountant" as string },
  useJobs: vi.fn((status?: unknown, enabled?: unknown) => {
    void status;
    void enabled;
    return {
      data: { jobs: [], total: 0 },
      isLoading: false,
      error: null as Error | null,
      refetch: vi.fn(),
    };
  }),
  retry: { mutate: vi.fn(), isPending: false, variables: undefined as string | undefined },
}));

vi.mock("@/lib/hooks/use-me", () => ({
  useMe: () => ({ data: hooks.me }),
}));

vi.mock("@/lib/hooks/use-jobs", () => ({
  useJobs: (status?: unknown, enabled?: unknown) => hooks.useJobs(status, enabled),
  useRetryJob: () => hooks.retry,
}));

vi.mock("@/lib/hooks/use-url-state", () => ({
  enumCodec: (allowed: readonly string[]) => ({
    encode: (value: string) => value,
    decode: (value: string) => (allowed.includes(value) ? value : null),
  }),
  useUrlState: vi.fn(),
}));

vi.mock("@/components/kit/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/components/kit/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => React.createElement("div", null, children),
}));

vi.mock("@/components/kit/page-header", () => ({
  PageHeader: ({ title, description }: { title: string; description?: string }) =>
    React.createElement("header", null, React.createElement("h1", null, title), React.createElement("p", null, description)),
}));

vi.mock("@/components/kit/data-table", () => ({
  DataTable: ({ emptyState }: { emptyState: React.ReactNode }) => React.createElement("div", null, emptyState),
}));

vi.mock("@/components/jobs-recorded-activity", () => ({
  JobsRecordedActivity: () => React.createElement("section", null, "activity panel"),
}));

import JobsPage from "./page-content";

beforeEach(() => {
  hooks.me = { role: "accountant" };
  hooks.useJobs.mockClear();
});

describe("JobsPage recorded activity tab", () => {
  it("shows the Recorded activity tab to operator roles allowed by the server route", () => {
    hooks.me = { role: "accountant" };
    const html = renderToStaticMarkup(React.createElement(JobsPage));
    expect(html).toContain("Recorded activity");
    expect(hooks.useJobs).toHaveBeenCalledWith(undefined, true);
  });

  it("hides Recorded activity from roles the server route rejects", () => {
    hooks.me = { role: "readonly" };
    const html = renderToStaticMarkup(React.createElement(JobsPage));
    expect(html).not.toContain("Recorded activity");
    expect(hooks.useJobs).toHaveBeenCalledWith(undefined, true);
  });
});
