import { describe, it, expect } from "vitest";
import {
  renderDunningTemplate,
  renderDunningTemplateWithOverrides,
  renderDunningParts,
  lineRef,
  polishDraft,
  type DunningContext,
  type DunningLineItem,
} from "./templates";

/**
 * templates.ts — deterministic wording pins. Focus: the NULL-invoiceNumber →
 * load-number fallback (prod reality: numbered invoicing unused), money formatting
 * via money.ts, and level-4 being an INTERNAL note (never a broker email).
 */

function item(overrides: Partial<DunningLineItem> = {}): DunningLineItem {
  return {
    financialsId: "fin_abc",
    invoiceNumber: null,
    loadNumber: "L-123",
    loadId: "load_abc",
    grossRateCents: 125050,
    dueDate: "2026-07-01",
    daysPastDue: 14,
    perInvoiceLevel: 2,
    ...overrides,
  };
}

function ctx(level: 1 | 2 | 3 | 4, items: DunningLineItem[] = [item()]): DunningContext {
  return {
    level,
    brokerName: "Acme Logistics",
    orgName: "Ship Fast LLC",
    items,
    totalCents: items.reduce((s, i) => s + i.grossRateCents, 0),
  };
}

describe("lineRef — reference fallback (C-2 NULL invoiceNumber pin)", () => {
  it("uses the invoice number when present", () => {
    expect(lineRef(item({ invoiceNumber: "INV-9" }))).toBe("Invoice INV-9");
  });
  it("FALLS BACK to the load number when invoiceNumber is NULL (prod reality)", () => {
    expect(lineRef(item({ invoiceNumber: null, loadNumber: "L-777" }))).toBe("Load L-777");
  });
  it("falls back to the load id when BOTH invoiceNumber and loadNumber are null", () => {
    expect(lineRef(item({ invoiceNumber: null, loadNumber: null, loadId: "load_xyz" }))).toBe("Load load_xyz");
  });
  it("treats a blank/whitespace invoiceNumber as absent", () => {
    expect(lineRef(item({ invoiceNumber: "   ", loadNumber: "L-1" }))).toBe("Load L-1");
  });
});

describe("renderDunningTemplate — level 1-3 broker emails", () => {
  it("level 1 body includes broker name, org name, formatted money, and the load ref", () => {
    const d = renderDunningTemplate(ctx(1));
    expect(d.internalOnly).toBe(false);
    expect(d.body).toContain("Acme Logistics");
    expect(d.body).toContain("Ship Fast LLC");
    expect(d.body).toContain("$1,250.50"); // formatUSD over 125050 cents
    expect(d.body).toContain("Load L-123"); // NULL invoiceNumber → load number
    expect(d.subject.length).toBeGreaterThan(0);
  });

  it("escalates firmness: level 2 'Second notice', level 3 'FINAL NOTICE'", () => {
    expect(renderDunningTemplate(ctx(2)).subject).toMatch(/second notice/i);
    expect(renderDunningTemplate(ctx(3)).subject).toMatch(/final notice/i);
  });

  it("renders multiple line items for a broker with several overdue loads", () => {
    const d = renderDunningTemplate(
      ctx(2, [item({ loadNumber: "L-1", grossRateCents: 100000 }), item({ loadNumber: "L-2", grossRateCents: 50000 })])
    );
    expect(d.body).toContain("Load L-1");
    expect(d.body).toContain("Load L-2");
    expect(d.body).toContain("$1,500.00"); // total 150000 cents
  });

  it("CONSOLIDATED statement: lists EVERY covered invoice + the summed integer-cents total, NULL invoiceNumber falls back to load number per-line", () => {
    // A 3-invoice broker statement: mixed invoiceNumber (present + NULL), integer-cents
    // amounts, one subject/body listing all three with a single total (owner grain).
    const d = renderDunningTemplate(
      ctx(3, [
        item({ financialsId: "f1", invoiceNumber: "INV-100", grossRateCents: 250000, daysPastDue: 55 }),
        item({ financialsId: "f2", invoiceNumber: null, loadNumber: "L-2", grossRateCents: 187000, daysPastDue: 40 }),
        item({ financialsId: "f3", invoiceNumber: null, loadNumber: null, loadId: "load_z", grossRateCents: 250000, daysPastDue: 30 }),
      ])
    );
    expect(d.body).toContain("Invoice INV-100"); // has an invoice number
    expect(d.body).toContain("Load L-2"); // NULL invoiceNumber → load number
    expect(d.body).toContain("Load load_z"); // NULL both → load id
    // Total = 250000 + 187000 + 250000 = 687000 cents = $6,870.00 (summed as integer cents).
    expect(d.body).toContain("$6,870.00");
    expect(d.subject).toContain("$6,870.00");
  });

  it("subject references the total for a multi-invoice statement (count-agnostic wording, always the money)", () => {
    const d = renderDunningTemplate(ctx(1, [item({ grossRateCents: 300000 }), item({ grossRateCents: 387000 })]));
    expect(d.subject).toContain("$6,870.00"); // 300000 + 387000 = 687000 cents
  });

  it("singular vs plural day wording", () => {
    expect(renderDunningTemplate(ctx(1, [item({ daysPastDue: 1 })])).body).toContain("1 day past due");
    expect(renderDunningTemplate(ctx(1, [item({ daysPastDue: 5 })])).body).toContain("5 days past due");
  });
});

describe("renderDunningTemplate — level 4 internal call-note", () => {
  it("is internalOnly (never emailed to the broker) and reads as a call brief", () => {
    const d = renderDunningTemplate(ctx(4));
    expect(d.internalOnly).toBe(true);
    expect(d.body).toMatch(/do NOT email/i);
    expect(d.body).toContain("Acme Logistics");
  });
});

describe("renderDunningTemplate — guards", () => {
  it("throws on an unknown level (programming error, not runtime data)", () => {
    expect(() => renderDunningTemplate({ ...ctx(1), level: 9 as unknown as 1 })).toThrow();
  });
});

describe("safe-edit — renderDunningTemplateWithOverrides (prose editable, table IMMUTABLE)", () => {
  const twoInvoiceCtx = () =>
    ctx(2, [
      item({ financialsId: "f1", loadNumber: "L-1", grossRateCents: 250000, daysPastDue: 40 }),
      item({ financialsId: "f2", loadNumber: "L-2", grossRateCents: 437000, daysPastDue: 30 }),
    ]);

  it("no overrides → byte-for-byte identical to the plain template", () => {
    const c = twoInvoiceCtx();
    expect(renderDunningTemplateWithOverrides(c, {})).toEqual(renderDunningTemplate(c));
  });

  it("subjectOverride replaces the subject; body prose + table untouched", () => {
    const c = twoInvoiceCtx();
    const d = renderDunningTemplateWithOverrides(c, { subjectOverride: "Custom subject re PO 88" });
    expect(d.subject).toBe("Custom subject re PO 88");
    expect(d.body).toContain("$6,870.00"); // canonical total still present
  });

  it("prose opening + closing overrides replace ONLY the prose — the canonical table + total are byte-for-byte identical", () => {
    const c = twoInvoiceCtx();
    const plain = renderDunningTemplate(c);
    const parts = renderDunningParts(c);
    const d = renderDunningTemplateWithOverrides(c, {
      proseOpeningOverride: "Hi team — quick heads up on the open balance.",
      proseClosingOverride: "Thanks so much, please wire by Friday.",
    });
    // The owner's prose is in.
    expect(d.body).toContain("quick heads up on the open balance");
    expect(d.body).toContain("please wire by Friday");
    // The default prose is gone.
    expect(d.body).not.toContain("Our records show the following");
    expect(d.body).not.toContain("remit payment promptly");
    // The CANONICAL TABLE block is present verbatim (same as the plain render).
    expect(d.body).toContain(parts.table);
    expect(plain.body).toContain(parts.table);
    // Every money number survives a full rewrite.
    expect(d.body).toContain("Load L-1");
    expect(d.body).toContain("Load L-2");
    expect(d.body).toContain("$2,500.00");
    expect(d.body).toContain("$4,370.00");
    expect(d.body).toContain("$6,870.00");
  });

  it("the canonical table is byte-for-byte identical WITH and WITHOUT overrides (money can never be forged/omitted)", () => {
    const c = twoInvoiceCtx();
    const table = renderDunningParts(c).table;
    const withOv = renderDunningTemplateWithOverrides(c, {
      subjectOverride: "x",
      proseOpeningOverride: "y",
      proseClosingOverride: "z",
    });
    const without = renderDunningTemplateWithOverrides(c, {});
    expect(withOv.body).toContain(table);
    expect(without.body).toContain(table);
  });

  it("an EMPTY-STRING override is treated as ABSENT (falls back to the template part — never a blank section)", () => {
    const c = twoInvoiceCtx();
    const plain = renderDunningTemplate(c);
    const d = renderDunningTemplateWithOverrides(c, {
      subjectOverride: "   ",
      proseOpeningOverride: "",
      proseClosingOverride: "\n\t",
    });
    expect(d.subject).toBe(plain.subject);
    expect(d.body).toBe(plain.body); // identical — all overrides blank ⇒ pure template
  });

  it("an attributed note is appended after the closing", () => {
    const c = twoInvoiceCtx();
    const d = renderDunningTemplateWithOverrides(c, { note: "Ref PO 4471." });
    expect(d.body).toContain("— Ref PO 4471.");
  });

  it("level-4 overrides render into the INTERNAL call-note (internalOnly stays true)", () => {
    const c = ctx(4);
    const d = renderDunningTemplateWithOverrides(c, { proseOpeningOverride: "Call their AP lead first." });
    expect(d.internalOnly).toBe(true);
    expect(d.body).toContain("Call their AP lead first.");
    expect(d.body).toContain("$1,250.50"); // canonical amount still in the note
  });
});

describe("polishDraft — the future-LLM hook point", () => {
  it("v1 identity: returns the deterministic draft unchanged", () => {
    const c = ctx(1);
    const draft = renderDunningTemplate(c);
    expect(polishDraft(c, draft)).toEqual(draft);
  });
});

describe("R3 broken-promise opening (code-built, no LLM, no level jump)", () => {
  it("prepends the deterministic sentence naming the promised date for an EMAIL level", () => {
    const c: DunningContext = { ...ctx(2), brokenPromise: { promisedDate: "2026-06-28" } };
    const parts = renderDunningParts(c);
    expect(parts.proseOpening).toMatch(/^We had noted your payment commitment for Jun 28, 2026; our records do not yet show payment\./);
    // The canonical table + total are untouched (money never moves).
    expect(parts.table).toContain("$1,250.50");
  });

  it("does NOT change the level — a broken promise decorates prose only", () => {
    const withBP: DunningContext = { ...ctx(1), brokenPromise: { promisedDate: "2026-06-28" } };
    expect(withBP.level).toBe(1); // authority unchanged
    const draft = renderDunningTemplate(withBP);
    expect(draft.body).toContain("We had noted your payment commitment for");
    expect(draft.internalOnly).toBe(false);
  });

  it("is SKIPPED for level 4 (an internal call-note is never a broker email)", () => {
    const c: DunningContext = { ...ctx(4), brokenPromise: { promisedDate: "2026-06-28" } };
    const parts = renderDunningParts(c);
    expect(parts.proseOpening).not.toContain("We had noted your payment commitment");
    expect(parts.internalOnly).toBe(true);
  });

  it("absent brokenPromise renders the plain opening (no decoration)", () => {
    const parts = renderDunningParts(ctx(2));
    expect(parts.proseOpening).not.toContain("We had noted your payment commitment");
  });

  it("a null promised date degrades to the em-dash placeholder, never a crash", () => {
    const c: DunningContext = { ...ctx(2), brokenPromise: { promisedDate: null } };
    const parts = renderDunningParts(c);
    expect(parts.proseOpening).toContain("We had noted your payment commitment for —;");
  });
});
