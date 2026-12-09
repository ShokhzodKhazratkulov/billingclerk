import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  role: "dispatcher",
  statements: [] as Array<Record<string, unknown>>,
  isPending: false,
  isError: false,
  sendPending: false,
  refetch: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock("@/lib/hooks/use-me", () => ({ useMe: () => ({ data: { role: state.role } }) }));
// Static render has no ConfirmProvider; the hook just needs to return a fn.
vi.mock("@/components/kit/confirm", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/lib/hooks/use-weekly-statements", () => ({
  useWeeklyStatements: () => ({
    data: { statements: state.statements },
    isPending: state.isPending,
    isError: state.isError,
    refetch: state.refetch,
  }),
  useSendWeeklyStatement: () => ({ isPending: state.sendPending, mutate: state.mutate }),
}));

import { DispatchWeekRail, EMPTY_LANE_TOTALS, deliverStatement } from "./dispatch-week-rail";

function render(driverId: string | null = "driver-1") {
  return renderToStaticMarkup(React.createElement(DispatchWeekRail, {
    totals: { ...EMPTY_LANE_TOTALS, gross: 150_000, count: 1, bill: 1, cut: 30_000, pay: 120_000 },
    laneName: "Pat Driver",
    driverId,
    periodStart: "2026-07-13",
    periodEnd: "2026-07-19",
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.role = "dispatcher";
  state.statements = [];
  state.isPending = false;
  state.isError = false;
  state.sendPending = false;
});

describe("DispatchWeekRail", () => {
  it("renders value-first weekly totals without the company-cut row", () => {
    const html = render();
    expect(html).toMatch(/\$1,500\.00<\/span><span class="text-muted-foreground">Gross/);
    expect(html).toMatch(/1 load<\/span><span class="text-muted-foreground">Bill 1 · COD 0/);
    expect(html).toMatch(/\$1,200\.00<\/span><span class="text-muted-foreground">Pay/);
    expect(html).not.toContain(">Cut<");
    expect(html).not.toContain("$300.00");
  });

  it("links any authenticated board reader to the exact-week settlement flow", () => {
    const html = render();
    expect(html).toContain("Create statement");
    expect(html).toContain("/settlements?driver=driver-1&amp;from=2026-07-13&amp;to=2026-07-19");
  });

  it("shows preview and last-send metadata to readers without exposing send controls", () => {
    state.statements = [{
      id: "stmt-1",
      driverId: "driver-1",
      status: "Finalized",
      telegramLinked: true,
      lastSent: { channel: "telegram", sentAt: "2026-07-15T14:30:00.000Z" },
    }];
    const html = render();
    expect(html).toContain("/settlements/stmt-1/statement");
    expect(html).toContain("Preview statement");
    expect(html).toContain("Last sent:");
    expect(html).toContain("telegram");
    expect(html).not.toContain(">Email<");
    expect(html).not.toContain(">Telegram<");
  });

  it("offers both channels only to a send-authorized user with a linked driver", () => {
    state.role = "accountant";
    state.sendPending = true;
    state.statements = [{
      id: "stmt-1",
      driverId: "driver-1",
      status: "Paid",
      telegramLinked: true,
      lastSent: null,
    }];
    const html = render();
    expect(html).toContain(">Email<");
    expect(html).toContain(">Telegram<");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it("shows an explicit retry when weekly statement metadata fails", () => {
    state.isError = true;
    expect(render()).toContain("Statements unavailable · Retry");
  });
});

describe("deliverStatement — the review-before-send gate", () => {
  const args = (over: Record<string, unknown> = {}) => ({
    statement: { id: "st-1" },
    isPending: false,
    channel: "email" as const,
    laneName: "Alice",
    periodStart: "2026-07-13",
    periodEnd: "2026-07-19",
    ...over,
  });

  it("mutates ONLY after the confirm resolves true", async () => {
    const mutate = vi.fn();
    const confirm = vi.fn().mockResolvedValue(true);
    await deliverStatement({ ...args(), confirm, mutate });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({ id: "st-1", channel: "email" });
  });

  it("a declined confirm sends NOTHING (the whole point of the gate)", async () => {
    const mutate = vi.fn();
    const confirm = vi.fn().mockResolvedValue(false);
    await deliverStatement({ ...args(), confirm, mutate });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mutate).not.toHaveBeenCalled();
  });

  it("never even asks while a send is pending or without a statement", async () => {
    const mutate = vi.fn();
    const confirm = vi.fn();
    await deliverStatement({ ...args({ isPending: true }), confirm, mutate });
    await deliverStatement({ ...args({ statement: undefined }), confirm, mutate });
    expect(confirm).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("names the exact recipient, period, and channel in the confirm copy", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    await deliverStatement({ ...args({ channel: "telegram" as const }), confirm, mutate: vi.fn() });
    const copy = confirm.mock.calls[0][0];
    expect(copy.title).toBe("Send Alice's weekly statement?");
    expect(copy.body).toContain("Alice");
    expect(copy.body).toContain("Telegram");
    expect(copy.confirmLabel).toBe("Send by Telegram");
    expect(copy.destructive).toBe(false);
  });
});
