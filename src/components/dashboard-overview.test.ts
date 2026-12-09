import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/auth-client", () => ({ authClient: { getSession: vi.fn() } }));
vi.mock("@/lib/hooks/use-loads", () => ({
  useLoads: () => ({ data: [], isLoading: false }),
  useDrivers: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/lib/hooks/use-trip-settings", () => ({ useTripSettings: () => ({ data: undefined }) }));
vi.mock("@/components/kit/app-shell", () => ({ AppShell: ({ children }: { children: ReactNode }) => createElement("main", null, children) }));
vi.mock("@/components/onboarding-checklist", () => ({ OnboardingChecklist: () => null }));
vi.mock("@/components/drill-down-drawer", () => ({ DrillDownDrawer: () => null }));
vi.mock("@/components/ar-aging-bar", () => ({ ArAgingBar: () => null }));
vi.mock("@/components/billing-pipeline", () => ({ BillingPipeline: () => null }));
vi.mock("@/components/overdue-call-list", () => ({ OverdueCallList: () => null }));
vi.mock("@/components/stat-card", () => ({
  StatCard: ({ label, value }: { label: string; value: string }) => createElement("article", { "data-kpi": true }, label, " ", value),
}));
vi.mock("@/components/compliance/compliance-dashboard-card", () => ({
  ComplianceDashboardCard: () => createElement("article", { "data-kpi": true }, "Docs due for renewal"),
}));
vi.mock("@/components/kit/info-hint", () => ({
  InfoHint: ({ label }: { label: string }) => createElement("span", null, `About ${label}`),
}));

import Dashboard from "@/app/page-content";
import { DashboardExceptionCard } from "./dashboard-exception-card";
import { Clock } from "@/components/kit/icons";

describe("Dashboard composition", () => {
  it("puts four headline metrics before attention and keeps context after the actionable categories", () => {
    const html = renderToStaticMarkup(createElement(Dashboard));
    const headline = html.match(/<section aria-label="Headline metrics"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
    expect(headline.match(/data-kpi="true"/g)).toHaveLength(4);
    for (const label of ["Outstanding AR", "Unbilled", "Revenue (Monthly)", "Direct-load margin % (Monthly)"]) {
      expect(headline).toContain(label);
    }
    for (const label of ["DSO", "Booked Forward", "Docs due for renewal"]) {
      expect(headline).not.toContain(label);
      expect(html.indexOf(label)).toBeGreaterThan(html.indexOf("Needs Attention"));
    }
    expect(html).toContain('aria-label="Metric period"');
    expect(html).toContain('aria-label="View Needs review"');
    const reviewLink = html.match(/<a[^>]*aria-label="View Needs review"[^>]*href="([^"]+)"/)?.[1] ?? "";
    const reviewUrl = new URL(reviewLink.replaceAll("&amp;", "&"), "https://example.test");
    expect(reviewUrl.pathname).toBe("/dispatch");
    expect(JSON.parse(reviewUrl.searchParams.get("f") ?? "{}").needsReviewOnly).toBe(true);
  });

  it("keeps category count, full amount, explanatory hint and its destination together", () => {
    const html = renderToStaticMarkup(createElement(DashboardExceptionCard, {
      icon: Clock,
      count: 125,
      label: "Overdue (31+)",
      href: "/billing",
      tone: "danger",
      amount: "$1,234,567.89",
      hint: { what: "The established aging band", why: "Prioritize collection" },
    }));
    expect(html).toContain("125");
    expect(html).toContain("$1,234,567.89");
    expect(html).toContain("About Overdue (31+)");
    expect(html).toContain('aria-label="View Overdue (31+)"');
    expect(html).toContain('href="/billing"');
  });
});
