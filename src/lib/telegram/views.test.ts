import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ default: {} }));

import { unbilledView, overdueView } from "./views";
import { RICH_TABLE_MAX_ROWS } from "@/lib/telegram/format";

const unbilledRow = (i: number) => ({
  loadId: `cld${i}`,
  loadRef: `L${i}`,
  customerName: `B${i}`,
  grossRate: 1000,
  deliveryDate: null,
});
const overdueRow = (i: number) => ({
  loadId: `cld${i}`,
  loadRef: `L${i}`,
  customerName: `B${i}`,
  grossRate: 1000,
  daysLate: i + 1,
});

describe("unbilledView", () => {
  it("puts one inv: button per visible row and a Next button when truncated", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 4 }, (_, i) => unbilledRow(i));
    const kb = unbilledView(rows).keyboard!.inline_keyboard;
    const flat = kb.flat();
    const invButtons = flat.filter((b) => "callback_data" in b && b.callback_data.startsWith("inv:"));
    expect(invButtons.length).toBe(RICH_TABLE_MAX_ROWS);
    expect(invButtons[0]).toMatchObject({ callback_data: "inv:cld0" });
    const next = flat.find((b) => "callback_data" in b && b.callback_data.startsWith("unbp:"));
    expect(next).toMatchObject({ callback_data: `unbp:${RICH_TABLE_MAX_ROWS}`, text: "Next 4 →" });
  });

  it("second page buttons cover the paged rows, no Next on the last page", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 4 }, (_, i) => unbilledRow(i));
    const flat = unbilledView(rows, RICH_TABLE_MAX_ROWS).keyboard!.inline_keyboard.flat();
    expect(flat.filter((b) => "callback_data" in b && b.callback_data.startsWith("inv:")).length).toBe(4);
    expect(flat.some((b) => "callback_data" in b && b.callback_data.startsWith("unbp:"))).toBe(false);
  });
});

describe("overdueView", () => {
  it("adds only a pagination button, and only when truncated", () => {
    const few = Array.from({ length: 3 }, (_, i) => overdueRow(i));
    expect(overdueView(few).keyboard).toBeUndefined();
    const many = Array.from({ length: RICH_TABLE_MAX_ROWS + 1 }, (_, i) => overdueRow(i));
    const flat = overdueView(many).keyboard!.inline_keyboard.flat();
    expect(flat).toHaveLength(1);
    expect(flat[0]).toMatchObject({ callback_data: `ovdp:${RICH_TABLE_MAX_ROWS}` });
  });
});

import { driversView, loadsView, customersView } from "./views";

const driverRow = (i: number) => ({
  name: `D${i}`,
  status: "Active",
  unitNumber: null,
  activeLoads: i,
  marginPercent: 25,
});
const loadRow = (i: number) => ({
  loadRef: `L${i}`,
  status: "InTransit",
  customerName: `B${i}`,
  driverAssigned: null,
  grossRate: 1000,
  pickupDate: null,
});
const customerRow = (i: number) => ({
  name: `C${i}`,
  status: i === 0 ? "Blocked" : "Active",
  loadCount: i,
  owedCents: i * 100,
});

describe("entity-list views (T1b)", () => {
  it("driversView paginates with drvp: callbacks", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 2 }, (_, i) => driverRow(i));
    const flat = driversView(rows).keyboard!.inline_keyboard.flat();
    expect(flat).toHaveLength(1);
    expect(flat[0]).toMatchObject({ callback_data: `drvp:${RICH_TABLE_MAX_ROWS}`, text: "Next 2 →" });
    expect(driversView(rows, RICH_TABLE_MAX_ROWS).keyboard).toBeUndefined(); // last page
    expect(driversView(rows.slice(0, 3)).keyboard).toBeUndefined(); // no pagination needed
  });

  it("loadsView carries the status filter in the ldp: callback", () => {
    const rows = Array.from({ length: RICH_TABLE_MAX_ROWS + 1 }, (_, i) => loadRow(i));
    const flat = loadsView(rows, "Delivered", "Delivered").keyboard!.inline_keyboard.flat();
    expect(flat[0]).toMatchObject({ callback_data: `ldp:Delivered:${RICH_TABLE_MAX_ROWS}` });
    const ws = loadsView(rows, "active", "ws").keyboard!.inline_keyboard.flat();
    expect(ws[0]).toMatchObject({ callback_data: `ldp:ws:${RICH_TABLE_MAX_ROWS}` });
  });

  it("customersView renders blocked flag and escapes content", () => {
    const rows = [customerRow(0), { ...customerRow(1), name: "A&B <Bros>" }];
    const v = customersView(rows);
    expect(v.richHtml).toContain("🚫 Blocked");
    expect(v.richHtml).toContain("A&amp;B &lt;Bros&gt;");
    expect(v.keyboard).toBeUndefined();
  });
});
