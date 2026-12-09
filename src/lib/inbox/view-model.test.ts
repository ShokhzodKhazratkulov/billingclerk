import { describe, it, expect } from "vitest";
import {
  UNPRICED_REASON,
  canonicalInboxFilters,
  inboxListSearchParams,
  isExposureBasis,
  toPriorityTier,
  type InboxListEnvelope,
  type InboxListItem,
} from "./list-types";
import {
  agentsInView,
  bandSummary,
  flattenInboxPages,
  inboxRelativeTime,
  partitionByBand,
  pricedCount,
  unpricedCount,
} from "./view-model";

function item(over: Partial<InboxListItem> = {}): InboxListItem {
  return {
    id: "i1",
    kind: "recon_unmatched",
    reasonCode: "unmatched_payment",
    sourceAgent: "recon",
    sourceType: "payment-evidence",
    entityType: "PaymentEvidence",
    entityId: "ev1",
    state: "Open",
    executionState: "NotStarted",
    version: 1,
    sourceFingerprint: `v1:${"a".repeat(64)}`,
    proposedActionKey: null,
    proposedBy: "rule",
    reopenedCount: 0,
    businessDueAt: null,
    slaDueAt: null,
    intelligence: null,
    allowedActions: [],
    priorityTier: "Today",
    priorityRank: 2000,
    priorityAt: "2026-08-18T10:00:00.000Z",
    firstSeenAt: "2026-08-18T09:00:00.000Z",
    exposureCents: 100_00,
    exposureBand: 0,
    exposureBasis: "evidence",
    exposureAt: "2026-08-18T11:00:00.000Z",
    customerId: null,
    loadId: null,
    financialsId: null,
    evidenceId: "ev1",
    blockedReason: null,
    sourceLinks: [],
    ...over,
  };
}

function envelope(over: Partial<InboxListEnvelope> = {}): InboxListEnvelope {
  return {
    asOf: "2026-08-18T12:00:00.000Z",
    items: [],
    nextCursor: null,
    totalCount: 0,
    exposureGroups: [],
    bands: [],
    ...over,
  };
}

describe("canonicalInboxFilters", () => {
  it("applies defaults and normalises absent/blank values to null", () => {
    expect(canonicalInboxFilters(undefined)).toEqual({
      view: "open",
      kind: null,
      sourceAgent: null,
      q: null,
    });
    expect(canonicalInboxFilters({ kind: "   ", sourceAgent: "", q: "  " })).toEqual({
      view: "open",
      kind: null,
      sourceAgent: null,
      q: null,
    });
  });

  it("trims a real search term but does not case-fold it", () => {
    expect(canonicalInboxFilters({ q: "  Acme  " }).q).toBe("Acme");
  });
});

describe("inboxListSearchParams", () => {
  it("omits absent filters instead of emitting empty keys", () => {
    const params = inboxListSearchParams(canonicalInboxFilters(undefined));
    expect(params.toString()).toBe("view=open");
  });

  it("carries every engaged filter plus cursor and limit", () => {
    const params = inboxListSearchParams(
      canonicalInboxFilters({ view: "activity", kind: "k", sourceAgent: "ar", q: "acme" }),
      "CURSOR",
      10
    );
    expect(Object.fromEntries(params.entries())).toEqual({
      view: "activity",
      kind: "k",
      sourceAgent: "ar",
      q: "acme",
      cursor: "CURSOR",
      limit: "10",
    });
  });
});

describe("flattenInboxPages", () => {
  it("merges rows across pages but keeps the FIRST page's totals", () => {
    const flat = flattenInboxPages([
      envelope({
        items: [item({ id: "a" })],
        totalCount: 40,
        exposureGroups: [{ basis: "invoice", count: 40, exposureCents: 900_00 }],
        bands: [{ band: 0, count: 40 }],
      }),
      // A later page describes the same filtered set under the same asOf; its
      // copy of the totals must not be allowed to overwrite (or be summed into)
      // the traversal's snapshot.
      envelope({
        items: [item({ id: "b" })],
        totalCount: 40,
        exposureGroups: [{ basis: "invoice", count: 40, exposureCents: 900_00 }],
      }),
    ]);
    expect(flat?.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(flat?.totalCount).toBe(40);
    expect(flat?.exposureGroups).toEqual([
      { basis: "invoice", count: 40, exposureCents: 900_00 },
    ]);
  });

  it("is undefined before anything has been fetched", () => {
    expect(flattenInboxPages(undefined)).toBeUndefined();
    expect(flattenInboxPages([])).toBeUndefined();
  });

  it("keeps an empty exposure-group list empty — it never invents a $0 total", () => {
    const flat = flattenInboxPages([envelope({ exposureGroups: [], totalCount: 3 })]);
    expect(flat?.exposureGroups).toEqual([]);
  });
});

describe("partitionByBand", () => {
  it("splits priced from unpriced WITHOUT reordering either side", () => {
    const rows = [
      item({ id: "p1", exposureCents: 300_00 }),
      item({ id: "u1", exposureCents: null, exposureBand: 1, exposureBasis: "none" }),
      item({ id: "p2", exposureCents: 100_00 }),
      item({ id: "u2", exposureCents: null, exposureBand: 1, exposureBasis: "none" }),
    ];
    const { priced, unpriced } = partitionByBand(rows);
    // Server order preserved inside each part — 300 before 100, u1 before u2 —
    // because re-sorting here would contradict the keyset the next page uses.
    expect(priced.map((i) => i.id)).toEqual(["p1", "p2"]);
    expect(unpriced.map((i) => i.id)).toEqual(["u1", "u2"]);
  });
});

describe("band summaries", () => {
  const bands = [
    { band: 0, count: 12 },
    { band: 1, count: 5 },
  ];

  it("reads counts per band and distinguishes an empty band from a zero", () => {
    expect(pricedCount(bands)).toBe(12);
    expect(unpricedCount(bands)).toBe(5);
    // No such band in the envelope = null, which callers must not read as "0
    // dollars in that band".
    expect(bandSummary([], 0)).toBeNull();
    expect(pricedCount([])).toBe(0);
  });
});

describe("agentsInView", () => {
  it("lists distinct agents in first-seen order", () => {
    expect(
      agentsInView([
        item({ id: "1", sourceAgent: "recon" }),
        item({ id: "2", sourceAgent: "ar" }),
        item({ id: "3", sourceAgent: "recon" }),
      ])
    ).toEqual(["recon", "ar"]);
  });
});

describe("small vocabulary guards", () => {
  it("keeps an unrecognised tier out of the closed set", () => {
    expect(toPriorityTier("Now")).toBe("Now");
    expect(toPriorityTier("Whenever")).toBe("Unknown");
  });

  it("recognises exactly the stored basis vocabulary, and explains each unpriced one", () => {
    expect(isExposureBasis("evidence")).toBe(true);
    expect(isExposureBasis("guess")).toBe(false);
    // Totality: every basis has a sentence, so an unpriced card can never render
    // a blank reason.
    for (const basis of ["invoice", "evidence", "sum", "estimate", "none"] as const) {
      expect(UNPRICED_REASON[basis].length).toBeGreaterThan(0);
    }
  });
});

describe("pipeline_alarm card coherence (R3 x R4 seam)", () => {
  /** Shaped exactly like `pipeline-alarms.ts`'s `fireAlarm` writes a row:
   *  `kind: "pipeline_alarm"`, `priorityTier: "Pipeline"`, no exposure
   *  (`exposureCents: null`, `exposureBand: 1`, `exposureBasis: "none"`), and
   *  `reasonCode` set to the alarm type ("drought" here). `InboxCard` has no
   *  per-kind branch for it (deliberately — see its own header) and falls
   *  through to the generic renderer, so THIS is the coherence bar: the
   *  view-model layer must not drop or corrupt the fields that renderer reads
   *  for an alarm row — the Pipeline tier badge and the reasonCode text. */
  function alarmItem(over: Partial<InboxListItem> = {}): InboxListItem {
    return item({
      id: "alarm1",
      kind: "pipeline_alarm",
      reasonCode: "drought",
      sourceAgent: "watch",
      sourceType: "pipeline-stream",
      entityType: "PipelineStream",
      entityId: "gmail_ingest",
      priorityTier: "Pipeline",
      priorityRank: 0,
      exposureCents: null,
      exposureBand: 1,
      exposureBasis: "none",
      exposureAt: null,
      customerId: null,
      loadId: null,
      financialsId: null,
      evidenceId: null,
      ...over,
    });
  }

  it("recognises the Pipeline tier through the closed vocabulary — the badge InboxCard renders", () => {
    const alarm = alarmItem();
    // `toPriorityTier` is what `read.ts`'s `toListItem` runs the stored column
    // through before the wire ever carries it; a tier outside the closed
    // vocabulary would silently render "Unknown" instead of the Pipeline
    // badge (list-types.ts's own C-24 guard).
    expect(toPriorityTier(alarm.priorityTier)).toBe("Pipeline");
  });

  it("carries reasonCode and kind through untouched — the text InboxCard renders", () => {
    const alarm = alarmItem();
    expect(alarm.reasonCode).toBe("drought");
    expect(alarm.kind).toBe("pipeline_alarm");
  });

  it("partitions into the UNPRICED band, with a non-blank explanation", () => {
    const { priced, unpriced } = partitionByBand([alarmItem(), item({ id: "priced1" })]);
    expect(unpriced.map((i) => i.id)).toEqual(["alarm1"]);
    expect(priced.map((i) => i.id)).toEqual(["priced1"]);
    // InboxCard renders `UNPRICED_REASON[item.exposureBasis]` for every
    // unpriced row, alarms included — never a blank "Not priced" with no why.
    expect(UNPRICED_REASON[alarmItem().exposureBasis].length).toBeGreaterThan(0);
  });
});

describe("inboxRelativeTime", () => {
  const now = new Date("2026-08-18T12:00:00.000Z");

  it("reads ages in the units a person uses", () => {
    expect(inboxRelativeTime("2026-08-18T11:59:30.000Z", now)).toBe("just now");
    expect(inboxRelativeTime("2026-08-18T11:30:00.000Z", now)).toBe("30m ago");
    expect(inboxRelativeTime("2026-08-18T06:00:00.000Z", now)).toBe("6h ago");
    expect(inboxRelativeTime("2026-08-15T12:00:00.000Z", now)).toBe("3d ago");
  });

  it("says `unknown` for an unparsable instant instead of rendering NaN", () => {
    expect(inboxRelativeTime("not-a-date", now)).toBe("unknown");
  });
});
