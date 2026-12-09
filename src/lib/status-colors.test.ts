import { describe, it, expect } from "vitest";
import {
  loadStatusAccentClass,
  loadStatusVariant,
  invoiceStatusVariant,
  settlementStatusVariant,
} from "./status-colors";

describe("loadStatusAccentClass", () => {
  it("matches the byte-identical colors both prior call sites used for InTransit/Delivered", () => {
    // dispatch-week-card.tsx's STATUS_ACCENT map and dispatch-board-kanban.tsx's
    // column-dot ternary agreed on these colors before consolidation — this is
    // the drift guard: any future edit that changes one without the other now
    // fails here instead of silently diverging.
    expect(loadStatusAccentClass("InTransit")).toBe("bg-info");
    expect(loadStatusAccentClass("Delivered")).toBe("bg-money-pos");
  });

  it("reads muted for a terminal/unknown status (Cancelled, null, garbage) AND for the default Pending state (R4 color-contract fix)", () => {
    // Pending is the ordinary default state on the WEEK view (the default
    // dispatch mode) — it must NOT get the old "bg-warning" special case,
    // which painted the single most common status on the board amber.
    expect(loadStatusAccentClass("Pending")).toBe("bg-muted-foreground");
    expect(loadStatusAccentClass("Cancelled")).toBe("bg-muted-foreground");
    expect(loadStatusAccentClass(null)).toBe("bg-muted-foreground");
    expect(loadStatusAccentClass(undefined)).toBe("bg-muted-foreground");
    expect(loadStatusAccentClass("SomeUnknownStatus")).toBe("bg-muted-foreground");
  });
});

describe("loadStatusVariant", () => {
  it("keeps Delivered=success, InTransit=info, Cancelled=error unchanged", () => {
    expect(loadStatusVariant("Delivered")).toBe("success");
    expect(loadStatusVariant("InTransit")).toBe("info");
    expect(loadStatusVariant("Cancelled")).toBe("error");
  });

  it("demotes Pending (and anything unknown) to neutral — it is the default state, not an attention state (R4 color-contract fix)", () => {
    expect(loadStatusVariant("Pending")).toBe("neutral");
    expect(loadStatusVariant(null)).toBe("neutral");
    expect(loadStatusVariant(undefined)).toBe("neutral");
    expect(loadStatusVariant("SomeUnknownStatus")).toBe("neutral");
  });
});

describe("settlementStatusVariant", () => {
  it("keeps Paid=success, Finalized=info, Voided=error unchanged", () => {
    expect(settlementStatusVariant("Paid")).toBe("success");
    expect(settlementStatusVariant("Finalized")).toBe("info");
    expect(settlementStatusVariant("Voided")).toBe("error");
  });

  it("demotes Draft (and anything unknown) to neutral — the ordinary editable default, not an attention state (R4 color-contract fix)", () => {
    expect(settlementStatusVariant("Draft")).toBe("neutral");
    expect(settlementStatusVariant(null)).toBe("neutral");
    expect(settlementStatusVariant(undefined)).toBe("neutral");
  });
});

describe("invoiceStatusVariant", () => {
  it("gives Sent a distinct, stronger variant than Invoiced", () => {
    // Sent (emailed to the broker) must read as further-along than Invoiced
    // (number minted, not yet sent) — they used to share "info".
    expect(invoiceStatusVariant("Sent")).toBe("warning");
    expect(invoiceStatusVariant("Invoiced")).toBe("info");
    expect(invoiceStatusVariant("Sent")).not.toBe(invoiceStatusVariant("Invoiced"));
  });

  it("keeps Paid=success and Overdue=error unchanged", () => {
    expect(invoiceStatusVariant("Paid")).toBe("success");
    expect(invoiceStatusVariant("Overdue")).toBe("error");
  });

  it("defaults unbilled/unknown statuses to neutral", () => {
    expect(invoiceStatusVariant(null)).toBe("neutral");
    expect(invoiceStatusVariant(undefined)).toBe("neutral");
    expect(invoiceStatusVariant("Pending")).toBe("neutral");
  });
});
