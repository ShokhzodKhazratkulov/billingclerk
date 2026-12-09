import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Load } from "@/lib/hooks/use-loads";
import { addDaysUTC, formatDateUTC, toDayStringUTC } from "@/lib/date-utils";

// classifyBillingSections (src/lib/billing-sections.ts) buckets a billed,
// unpaid load into Upcoming only while its dueDate is >= "today", and a paid
// load into Recently Paid only while its paidDate is within the last 30
// days; a fixed calendar date goes stale the moment it passes/expires and
// silently reclassifies these fixtures with zero markup change
// (D-2026-0721-2: a hardcoded dueDate "2026-07-20" flipped 3 "upcoming"
// tests red at midnight; a later hardcoded paidDate "2026-07-14" fell out of
// the 30-day Recently Paid window by calendar rollover). The whole suite
// freezes "now" with fake timers so `new Date()` inside the component under
// test can never disagree with these derived fixtures, today or on any
// future run.
const FROZEN_NOW = new Date("2026-08-18T12:00:00.000Z");
const UPCOMING_DUE_DATE = toDayStringUTC(addDaysUTC(FROZEN_NOW, 30));
const UPCOMING_DUE_DATE_LABEL = formatDateUTC(UPCOMING_DUE_DATE);
// Comfortably inside the 30-day Recently Paid window, relative to FROZEN_NOW.
const RECENT_PAID_DATE = toDayStringUTC(addDaysUTC(FROZEN_NOW, -5));
const RECENT_PAID_DATE_LABEL = formatDateUTC(RECENT_PAID_DATE);

const resendState = vi.hoisted(() => ({
  deliveries: [] as Array<{ loadId: string; sentAt: string }>,
  isPending: false,
  variables: undefined as string | undefined,
  mutate: vi.fn(),
}));
const callState = vi.hoisted(() => ({ isPending: false, mutate: vi.fn() }));
vi.mock("@/lib/hooks/use-invoice-resend", () => ({
  useInvoiceDeliveries: () => ({ data: resendState.deliveries }),
  useResendInvoice: () => ({
    isPending: resendState.isPending,
    variables: resendState.variables,
    mutate: resendState.mutate,
  }),
  // Reminder review dialog (only mounts once "Send reminder" is clicked —
  // never in these static renders, but the module mock must export it).
  useInvoiceEmailPreview: () => ({ isPending: true, isError: false, data: undefined }),
}));
vi.mock("@/lib/hooks/use-invoice-call", () => ({
  useLogInvoiceCall: () => ({ isPending: callState.isPending, mutate: callState.mutate }),
}));

import { PaymentsBoard, requestPaymentHistory } from "@/components/payments-board";

function load(partial: Partial<Load>): Load {
  const row = {
    id: "load-1",
    loadNumber: "L-100",
    customerName: "Acme Auto",
    needsReview: false,
    financials: {
      id: "fin-1",
      grossRate: 125_050,
      driverPay: 0,
      netProfit: 125_050,
      invoiceStatus: "Sent",
      dueDate: UPCOMING_DUE_DATE,
      invoiceNumber: "INV-100",
      paidDate: null,
    },
    ...partial,
  } as Load;
  if (row.financials) row.financials = { ...row.financials, id: `fin-${row.id}` };
  return row;
}

function render(loads: Load[], options?: { isLoading?: boolean; error?: Error | null; canResend?: boolean; canReviewIssues?: boolean }) {
  return renderToStaticMarkup(React.createElement(PaymentsBoard, {
    loads,
    isLoading: options?.isLoading ?? false,
    error: options?.error ?? null,
    onRetry: vi.fn(),
    onOpenLoad: vi.fn(),
    onRequestMarkPaid: vi.fn(),
    onOpenHistory: vi.fn(),
    canResend: options?.canResend ?? true,
    canReviewIssues: options?.canReviewIssues ?? true,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FROZEN_NOW);
  vi.clearAllMocks();
  resendState.deliveries = [];
  resendState.isPending = false;
  resendState.variables = undefined;
  callState.isPending = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PaymentsBoard", () => {
  it("uses semantic danger, warning, and success accents for the three sections", () => {
    const html = render([]);

    expect(html).toMatch(/border-t-danger[^\"]*" aria-labelledby="payments-actionRequired"/);
    expect(html.match(/bg-danger-bg text-danger/g)).toHaveLength(1);
    expect(html).toContain("ant-tag-error");

    expect(html).toMatch(/border-t-warning[^\"]*" aria-labelledby="payments-upcoming"/);
    expect(html.match(/bg-warning-bg text-warning/g)).toHaveLength(1);
    expect(html).toContain("ant-tag-warning");

    expect(html).toMatch(/border-t-success[^\"]*" aria-labelledby="payments-recentlyPaid"/);
    expect(html.match(/bg-success-bg text-success/g)).toHaveLength(1);
    expect(html).toContain("ant-tag-success");
  });

  it("renders all three payment sections with counts and cents totals", () => {
    const html = render([
      load({ id: "upcoming", loadNumber: "L-UP" }),
      load({
        id: "action",
        loadNumber: "L-ACTION",
        needsReview: true,
        financials: { ...load({}).financials!, grossRate: 25_025 },
      }),
      load({
        id: "paid",
        loadNumber: "L-PAID",
        financials: {
          ...load({}).financials!,
          grossRate: 50_010,
          invoiceStatus: "Paid",
          paidDate: new Date().toISOString(),
        },
      }),
    ]);

    expect(html).toContain("Upcoming Payments");
    expect(html).toContain("Action Required");
    expect(html).toContain("Recently Paid");
    expect(html).toContain("$1,250.50");
    expect(html).toContain("$250.25");
    expect(html).toContain("$500.10");
  });

  it("keeps list-row money inside the card at kanban column width", () => {
    const html = render([load({ id: "upcoming", loadNumber: "L-UP" })]);

    // List rows clip at their border and let the load-number label truncate,
    // so the fixed date/amount spans can never push outside the card
    // (regression: green gross bled out of Upcoming/Recently Paid columns).
    // Guard intent unchanged; markup itself matches ListPaymentRow already —
    // this only failed because the (now-fixed) stale dueDate fixture pushed
    // the row into the Action Required card instead of the list.
    expect(html).toMatch(/<article class="overflow-hidden rounded-md border/);
    expect(html).toMatch(/min-w-6 truncate font-mono[^>]*>L-UP</);
  });

  it("renders payer, due date, status, required action, and a drawer-open label", () => {
    const html = render([load({ needsReview: true })]);

    expect(html).toContain("Acme Auto");
    expect(html).toContain(UPCOMING_DUE_DATE_LABEL);
    expect(html).toContain("Sent");
    expect(html).toContain("Review extracted VIN and gross rate");
    expect(html).toContain("Open load L-100 for Acme Auto");
  });

  it("keeps three explicit empty states and documents the recent-payment window", () => {
    const html = render([]);

    expect(html).toContain("No upcoming payments");
    expect(html).toContain("No action required");
    expect(html).toContain("No recent payments");
    expect(html).toContain("Payments older than 30 days remain available in Billing.");
  });

  it("offers history on upcoming, action-required, and recently-paid rows", () => {
    const html = render([
      load({ id: "upcoming" }),
      load({ id: "action", needsReview: true }),
      load({
        id: "paid",
        financials: { ...load({}).financials!, invoiceStatus: "Paid", paidDate: new Date().toISOString() },
      }),
    ]);
    expect(html.match(/History/g)).toHaveLength(3);
  });

  it("routes a History action through the history-specific opener", () => {
    const openHistory = vi.fn();
    requestPaymentHistory(openHistory, "load-history");
    expect(openHistory).toHaveBeenCalledWith("load-history");
  });

  it("renders Action Required first, then Upcoming, then Recently Paid", () => {
    const html = render([
      load({ id: "upcoming", loadNumber: "L-UP" }),
      load({ id: "action", loadNumber: "L-ACTION", needsReview: true }),
      load({
        id: "paid",
        loadNumber: "L-PAID",
        financials: { ...load({}).financials!, invoiceStatus: "Paid", paidDate: new Date().toISOString() },
      }),
    ]);

    // The board is a work queue: what needs a human today sits above what does not.
    const actionAt = html.indexOf("Action Required");
    const upcomingAt = html.indexOf("Upcoming Payments");
    const paidAt = html.indexOf("Recently Paid");
    expect(actionAt).toBeGreaterThan(-1);
    expect(actionAt).toBeLessThan(upcomingAt);
    expect(upcomingAt).toBeLessThan(paidAt);
  });

  it("collapses Upcoming and Recently Paid into open list sections; Action Required stays a card", () => {
    const html = render([load({ id: "action", needsReview: true })]);
    // Exactly the two list sections are <details>; they render open, so a
    // collapsed section never hides its rows from the drag layer or a reader.
    expect(html.match(/<details[^>]*open/g)).toHaveLength(2);
    expect(html).toContain("<header");
  });

  it("gives list rows the minimal scannable line and keeps actions behind the disclosure", () => {
    const html = render([
      load({
        id: "paid",
        loadNumber: "L-PAID",
        financials: { ...load({}).financials!, invoiceStatus: "Paid", paidDate: RECENT_PAID_DATE },
      }),
    ]);

    // Collapsed line: broker, load#, the date that explains the section, amount.
    expect(html).toContain("Acme Auto");
    expect(html).toContain("L-PAID");
    expect(html).toContain(`Paid ${RECENT_PAID_DATE_LABEL}`);
    expect(html).toContain("$1,250.50");
    // Recently Paid never offers a reminder; History survives the collapse.
    expect(html).not.toContain("Send reminder");
    expect(html).toContain("History");
  });

  it("leads an upcoming list row with its due date, not its paid date", () => {
    // Guard survives: listRowDate (payments-board-rows.tsx) still keys off
    // section, not status — an Upcoming row must show "Due <dueDate>", never
    // paidDate. Date itself is derived (see UPCOMING_DUE_DATE) so the
    // assertion can't go stale the way the old hardcoded "7/20/2026" did.
    const html = render([load({ id: "upcoming" })]);
    expect(html).toContain(`Due ${UPCOMING_DUE_DATE_LABEL}`);
  });

  it("keeps drag, disclosure, and open as sibling controls", () => {
    // Focusable controls nested inside <summary> trigger axe's serious
    // nested-interactive rule. Each row action must own a separate button so
    // keyboard drag, disclosure, and one-click open cannot swallow each other.
    // Guard intent unchanged; ListPaymentRow already renders these three
    // sibling buttons with these exact aria-labels — this only failed because
    // the stale dueDate fixture put the row in the Action Required card.
    const html = render([load({ id: "upcoming", loadNumber: "L-UP" })]);
    expect(html).toContain("Drag invoice L-UP for Acme Auto between payment sections");
    expect(html).toContain("Expand payment details for load L-UP");
    expect(html).toContain('aria-expanded="false"');
    for (const summary of html.match(/<summary[^>]*>[\s\S]*?<\/summary>/g) ?? []) {
      expect(summary).not.toContain("<button");
      expect(summary).not.toContain('role="button"');
    }
  });

  it("opens a load from a collapsed list row in one click", () => {
    // Collapsing a row must not cost a gesture: the card rows open on click, so
    // the list row's text is a real button, not something behind the disclosure.
    const html = render([load({ id: "upcoming", loadNumber: "L-UP" })]);
    expect(html).toContain("Open load L-UP for Acme Auto");
  });

  it("uses the shared loading and error states", () => {
    expect(render([], { isLoading: true })).toContain("Loading data");
    const errorHtml = render([], { error: new Error("network unavailable") });
    expect(errorHtml).toContain("Couldn&#x27;t load data");
    expect(errorHtml).toContain("network unavailable");
    expect(errorHtml).toContain("Retry");
  });

  it("offers reminder sends only on unpaid sections and renders ledger dates", () => {
    resendState.deliveries = [{ loadId: "upcoming", sentAt: "2026-07-15T14:00:00.000Z" }];
    const html = render([
      load({ id: "upcoming", loadNumber: "L-UP" }),
      load({ id: "action", loadNumber: "L-ACTION", needsReview: true }),
      load({
        id: "paid",
        loadNumber: "L-PAID",
        financials: { ...load({}).financials!, invoiceStatus: "Paid", paidDate: new Date().toISOString() },
      }),
    ]);

    expect(html.match(/Send reminder/g)).toHaveLength(2);
    expect(html).toContain("Last sent: 7/15/2026");
    expect(html).toContain("Not sent manually");
  });

  it("keeps reminder controls read-only for roles outside the server gate", () => {
    const html = render([load({})], { canResend: false });
    expect(html).not.toContain("Send reminder");
    expect(html).not.toContain("Void invoice");
  });

  it("offers invoice revert only for server-eligible statuses", () => {
    const html = render([
      load({ id: "invoiced", financials: { ...load({}).financials!, invoiceStatus: "Invoiced" } }),
      load({ id: "sent", financials: { ...load({}).financials!, invoiceStatus: "Sent" } }),
      load({ id: "overdue", financials: { ...load({}).financials!, invoiceStatus: "Overdue" } }),
      load({ id: "pending", financials: { ...load({}).financials!, invoiceStatus: "Pending", invoiceNumber: null } }),
      load({
        id: "paid",
        financials: { ...load({}).financials!, invoiceStatus: "Paid", paidDate: new Date().toISOString() },
      }),
    ]);
    expect(html.match(/Void invoice/g)).toHaveLength(3);
  });

  it("shows call and existing review-flow actions only on Action Required rows", () => {
    // Guard intent unchanged: "Log call" has exactly one render site in the
    // component tree (DraggablePaymentRow, gated on sectionKey ===
    // "actionRequired" — payments-board-rows.tsx). The "expected 1, got 2"
    // failure was the stale dueDate fixture misclassifying the "upcoming" load
    // as Action Required too, not a second real surface; ListPaymentRow (used
    // by Upcoming/Recently Paid) never renders a call action.
    const html = render([
      load({ id: "upcoming" }),
      load({ id: "review", needsReview: true }),
    ]);
    expect(html.match(/Log call/g)).toHaveLength(1);
    expect(html.match(/Review issue/g)).toHaveLength(1);

    const readOnly = render([load({ needsReview: true })], {
      canResend: false,
      canReviewIssues: false,
    });
    expect(readOnly).not.toContain("Log call");
    expect(readOnly).not.toContain("Review issue");
  });
});
