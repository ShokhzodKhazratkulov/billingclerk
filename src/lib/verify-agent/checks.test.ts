import { describe, it, expect } from "vitest";
import {
  evaluateLoad,
  evaluateLoadFindings,
  parseDriftFields,
  driftFieldsChanged,
  newestParseBearingDoc,
  newestDocDate,
  isAfterLegacyCutoff,
  isKnownVerifyFixtureLoadNumber,
  VERIFY_ACTION_TYPE,
  VERIFY_CHECK_TYPES,
  VERIFY_LEGACY_CUTOFF,
  type LoadFacts,
  type DocFact,
} from "./checks";

/** A judgeable load (created AFTER the cutoff), no docs, no audits — override per test. */
function baseFacts(over: Partial<LoadFacts> = {}): LoadFacts {
  return {
    loadId: "load1",
    loadNumber: "L-1",
    customerName: "Acme Freight",
    loadStatus: "Delivered",
    invoiceStatus: "Pending",
    invoiceNumber: null,
    loadCreatedAt: "2026-07-15T12:00:00.000Z",
    currentGrossCents: 200_000,
    documents: [],
    audits: [],
    ...over,
  };
}

function doc(over: Partial<DocFact> = {}): DocFact {
  return {
    id: "doc1",
    filename: "ratecon.pdf",
    // Default kind "ratecon" (the ONLY verify comparand) so the money/VIN/route checks
    // treat it as the comparand. Override kind: "evidence" to model the drawer's
    // "Other evidence" attach (POD/BOL/lumper), which must NEVER be a comparand (F1).
    kind: "ratecon",
    parsedGrossCents: 200_000,
    createdAt: "2026-07-15T12:00:00.000Z",
    ...over,
  };
}

describe("isAfterLegacyCutoff", () => {
  it("a load created BEFORE the cutoff is legacy (exempt)", () => {
    expect(isAfterLegacyCutoff("2026-07-09T23:59:59.999Z")).toBe(false);
  });
  it("a load created AT the cutoff instant is judgeable (>= boundary)", () => {
    expect(isAfterLegacyCutoff(VERIFY_LEGACY_CUTOFF)).toBe(true);
  });
  it("a load created after the cutoff is judgeable", () => {
    expect(isAfterLegacyCutoff("2026-07-10T00:00:00.001Z")).toBe(true);
  });
});

describe("parseDriftFields — defensive changes-JSON parse", () => {
  it("null / empty / non-string → {}", () => {
    expect(parseDriftFields(null)).toEqual({});
    expect(parseDriftFields("")).toEqual({});
  });
  it("non-JSON string → {} (never throws)", () => {
    expect(parseDriftFields("{not json")).toEqual({});
  });
  it("a JSON primitive → {}", () => {
    expect(parseDriftFields("42")).toEqual({});
    expect(parseDriftFields('"a string"')).toEqual({});
    expect(parseDriftFields("null")).toEqual({});
  });
  it("a JSON array → {}", () => {
    expect(parseDriftFields("[1,2,3]")).toEqual({});
  });
  it("the legacy status-only {after:{status}} shape → {} (no money keys)", () => {
    expect(parseDriftFields(JSON.stringify({ after: { status: "Delivered" } }))).toEqual({});
  });
  it("a well-formed grossRate move → grossRate MoneyDiff", () => {
    const changes = JSON.stringify({ before: { grossRate: 200_000 }, after: { grossRate: 20_000 } });
    expect(parseDriftFields(changes)).toEqual({ grossRate: { before: 200_000, after: 20_000 } });
  });
  it("driverPay move alongside a non-money key → only driverPay carried", () => {
    const changes = JSON.stringify({
      before: { driverPay: 176_000, status: "X" },
      after: { driverPay: 150_000, status: "Y" },
    });
    expect(parseDriftFields(changes)).toEqual({ driverPay: { before: 176_000, after: 150_000 } });
  });
  it("a cleared field (present→null) is null on that side, not 0 (C-5)", () => {
    const changes = JSON.stringify({ before: { grossRate: 200_000 }, after: { grossRate: null } });
    expect(parseDriftFields(changes)).toEqual({ grossRate: { before: 200_000, after: null } });
  });
  it("a non-number money value (string/NaN) is treated as absent (null), never coerced", () => {
    const changes = JSON.stringify({ before: { grossRate: "200000" }, after: { grossRate: 20_000 } });
    expect(parseDriftFields(changes)).toEqual({ grossRate: { before: null, after: 20_000 } });
  });
  it("paidAmountCents / invoiceStatus are IGNORED (payment lifecycle, not drift)", () => {
    const changes = JSON.stringify({
      before: { paidAmountCents: 0, invoiceStatus: "Sent" },
      after: { paidAmountCents: 200_000, invoiceStatus: "Paid" },
    });
    expect(parseDriftFields(changes)).toEqual({});
  });
});

describe("driftFieldsChanged", () => {
  it("true when a field actually moved", () => {
    expect(driftFieldsChanged({ grossRate: { before: 200_000, after: 20_000 } })).toBe(true);
  });
  it("false when before === after (no move)", () => {
    expect(driftFieldsChanged({ grossRate: { before: 200_000, after: 200_000 } })).toBe(false);
  });
  it("false on an empty DriftFields", () => {
    expect(driftFieldsChanged({})).toBe(false);
  });
});

describe("newestParseBearingDoc / newestDocDate", () => {
  it("newestParseBearingDoc picks the latest doc WITH a parsedGrossCents", () => {
    const docs = [
      doc({ id: "old", parsedGrossCents: 100_000, createdAt: "2026-07-15T10:00:00Z" }),
      doc({ id: "new", parsedGrossCents: 250_000, createdAt: "2026-07-16T10:00:00Z" }),
      doc({ id: "nulldoc", parsedGrossCents: null, createdAt: "2026-07-17T10:00:00Z" }),
    ];
    expect(newestParseBearingDoc(docs)?.id).toBe("new");
  });
  it("newestParseBearingDoc returns null when no doc carries a parsed gross", () => {
    expect(newestParseBearingDoc([doc({ parsedGrossCents: null })])).toBeNull();
  });
  it("newestParseBearingDoc SKIPS an evidence-kind doc even with a parsed gross (F1)", () => {
    // A POD/BOL/lumper photo with an incidental dollar figure must NOT be a comparand.
    expect(newestParseBearingDoc([doc({ kind: "evidence", parsedGrossCents: 999_000 })])).toBeNull();
  });
  it("newestParseBearingDoc SKIPS a doc with an absent/unknown kind (F1, fail-safe)", () => {
    expect(newestParseBearingDoc([doc({ kind: null, parsedGrossCents: 999_000 })])).toBeNull();
    expect(newestParseBearingDoc([doc({ kind: "some-future-kind", parsedGrossCents: 999_000 })])).toBeNull();
  });
  it("newestParseBearingDoc accepts a ratecon-kind doc regardless of its source surface", () => {
    // Kind is the ONE truth — a ratecon that arrived on ANY surface is a comparand.
    expect(newestParseBearingDoc([doc({ id: "rc", kind: "ratecon", parsedGrossCents: 100_000 })])?.id).toBe("rc");
  });
  it("newestParseBearingDoc picks the newest RATECON doc, ignoring a newer evidence doc (F1)", () => {
    const docs = [
      doc({ id: "ratecon", kind: "ratecon", parsedGrossCents: 200_000, createdAt: "2026-07-15T10:00:00Z" }),
      doc({ id: "pod", kind: "evidence", parsedGrossCents: 850, createdAt: "2026-07-20T10:00:00Z" }),
    ];
    // The newer POD (lumper fee $8.50) is skipped; the real ratecon stays the comparand.
    expect(newestParseBearingDoc(docs)?.id).toBe("ratecon");
  });
  it("newestDocDate picks the latest doc of ANY kind", () => {
    const docs = [
      doc({ parsedGrossCents: null, createdAt: "2026-07-18T10:00:00Z" }),
      doc({ parsedGrossCents: 100_000, createdAt: "2026-07-15T10:00:00Z" }),
    ];
    expect(newestDocDate(docs)?.toISOString()).toBe("2026-07-18T10:00:00.000Z");
  });
});

describe("evaluateLoad — legacy cutoff", () => {
  it("a pre-cutoff load fires NOTHING even with a mismatch", () => {
    const facts = baseFacts({
      loadCreatedAt: "2026-07-01T00:00:00Z",
      currentGrossCents: 200_000,
      documents: [doc({ parsedGrossCents: 999_999 })],
    });
    expect(evaluateLoad(facts)).toBeNull();
  });
});

describe("evaluateLoad — no-doc", () => {
  it("a Delivered, unbilled load with zero linked documents → a no-doc finding", () => {
    const f = evaluateLoad(baseFacts({ documents: [] }));
    expect(f?.checkType).toBe("no-doc");
    expect(f?.fingerprint).toBe("no-doc:load1");
  });
  it("a parsedGrossCents-NULL doc still counts as 'has doc' (no no-doc card)", () => {
    // Only a null-parse doc present, current gross has nothing to compare → no card at all.
    const f = evaluateLoad(baseFacts({ documents: [doc({ parsedGrossCents: null })] }));
    expect(f).toBeNull();
  });
  it("does not nag before delivery", () => {
    expect(evaluateLoad(baseFacts({ loadStatus: "Pending", documents: [] }))).toBeNull();
    expect(evaluateLoadFindings(baseFacts({ loadStatus: "InTransit", documents: [] }))).toEqual([]);
  });
  it.each(["Invoiced", "Sent", "Overdue", "Paid"])(
    "does not turn missing paperwork into Inbox work once status is %s",
    (invoiceStatus) => {
      expect(evaluateLoad(baseFacts({ invoiceStatus, documents: [] }))).toBeNull();
    }
  );
  it("does not nag when an invoice number proves Billing already created the invoice", () => {
    expect(
      evaluateLoad(
        baseFacts({ invoiceStatus: "Pending", invoiceNumber: "INV-42", documents: [] })
      )
    ).toBeNull();
  });
  it("suppresses every verification finding once Billing says Paid", () => {
    const findings = evaluateLoadFindings(
      baseFacts({
        invoiceStatus: "Paid",
        currentGrossCents: 20_000,
        documents: [doc({ parsedGrossCents: 200_000 })],
      })
    );
    expect(findings).toEqual([]);
  });
});

describe("verify fixture hygiene", () => {
  it("recognizes only the exact observed production artifact", () => {
    expect(isKnownVerifyFixtureLoadNumber("SMOKE-TEST-001")).toBe(true);
    expect(isKnownVerifyFixtureLoadNumber("SMOKE-TEST-002")).toBe(false);
    expect(isKnownVerifyFixtureLoadNumber("SMOKE-TEST-001-REAL")).toBe(false);
    expect(isKnownVerifyFixtureLoadNumber(null)).toBe(false);
  });

  it("mints no finding for the known fixture even when a normal no-doc card would fire", () => {
    const fixture = baseFacts({ loadNumber: "SMOKE-TEST-001", documents: [] });
    expect(evaluateLoad(fixture)).toBeNull();
    expect(evaluateLoadFindings(fixture)).toEqual([]);
  });
});

describe("evaluateLoad — gross-mismatch", () => {
  it("current gross ≠ newest parse-bearing doc → gross-mismatch, with both numbers", () => {
    const f = evaluateLoad(
      baseFacts({ currentGrossCents: 20_000, documents: [doc({ parsedGrossCents: 200_000, id: "d9" })] })
    );
    expect(f?.checkType).toBe("gross-mismatch");
    expect(f?.payload.currentGrossCents).toBe(20_000);
    expect(f?.payload.docGrossCents).toBe(200_000);
    expect(f?.payload.docId).toBe("d9");
    expect(f?.fingerprint).toBe("gross-mismatch:load1:20000:200000:d9");
  });
  it("never treats an independently disproved parsed gross as a money comparand", () => {
    const facts = baseFacts({
      currentGrossCents: 60_000,
      documents: [doc({
        id: "bad-id-parse",
        parsedGrossCents: 39_152_700,
        verifyGrossConfirmed: false,
      })],
    });
    expect(evaluateLoad(facts)).toBeNull();
    expect(evaluateLoadFindings(facts).map((finding) => finding.checkType)).toEqual([
      "parse-unconfirmed",
    ]);
  });

  it("compares a split order's shared document with the commercial order total", () => {
    const facts = baseFacts({
      orderId: "order-1",
      isSplitOrder: true,
      isPrimaryOrderLoad: true,
      // The primary driver's allocation may be $600, but the fact builder supplies
      // the order-level $1,000 commercial gross here.
      currentGrossCents: 100_000,
      documents: [doc({ parsedGrossCents: 100_000 })],
    });
    expect(evaluateLoadFindings(facts)).toEqual([]);
  });

  it("does not mint a duplicate order-level finding on a split sibling", () => {
    const facts = baseFacts({
      isSplitOrder: true,
      isPrimaryOrderLoad: false,
      currentGrossCents: 60_000,
      documents: [doc({ parsedGrossCents: 100_000 })],
    });
    expect(evaluateLoadFindings(facts)).toEqual([]);
  });

  it("does not call an expected split-allocation edit post-document drift", () => {
    const facts = baseFacts({
      isSplitOrder: true,
      isPrimaryOrderLoad: true,
      documents: [doc({ parsedGrossCents: null, createdAt: "2026-07-15T12:00:00Z" })],
      audits: [{
        createdAt: "2026-07-16T09:00:00Z",
        changes: JSON.stringify({
          before: { grossRate: 100_000 },
          after: { grossRate: 60_000 },
        }),
      }],
    });
    expect(evaluateLoadFindings(facts)).toEqual([]);
  });
  it("compares against the NEWEST parse-bearing doc (a re-attached correction supersedes)", () => {
    const docs = [
      doc({ id: "orig", parsedGrossCents: 200_000, createdAt: "2026-07-15T10:00:00Z" }),
      doc({ id: "fixed", parsedGrossCents: 250_000, createdAt: "2026-07-16T10:00:00Z" }),
    ];
    const f = evaluateLoad(baseFacts({ currentGrossCents: 250_000, documents: docs }));
    // Current now equals the FIXED (newest) doc → converged → no card.
    expect(f).toBeNull();
  });
  it("current gross EQUALS the doc → converged → no card", () => {
    const f = evaluateLoad(baseFacts({ currentGrossCents: 200_000, documents: [doc({ parsedGrossCents: 200_000 })] }));
    expect(f).toBeNull();
  });
});

describe("evaluateLoad — post-doc-drift", () => {
  const docNoParse = doc({ parsedGrossCents: null, createdAt: "2026-07-15T12:00:00Z" });

  it("a grossRate edit AFTER the newest doc, with NO parse-bearing doc → drift", () => {
    const audits = [
      {
        createdAt: "2026-07-16T09:00:00Z",
        changes: JSON.stringify({ before: { grossRate: 200_000 }, after: { grossRate: 20_000 } }),
      },
    ];
    const f = evaluateLoad(baseFacts({ documents: [docNoParse], audits }));
    expect(f?.checkType).toBe("post-doc-drift");
    expect(f?.payload.drift).toEqual([{ field: "grossRate", beforeCents: 200_000, afterCents: 20_000 }]);
  });
  it("an edit that PREDATES the doc is NOT drift", () => {
    const audits = [
      {
        createdAt: "2026-07-14T09:00:00Z", // before the doc
        changes: JSON.stringify({ before: { grossRate: 200_000 }, after: { grossRate: 20_000 } }),
      },
    ];
    expect(evaluateLoad(baseFacts({ documents: [docNoParse], audits }))).toBeNull();
  });
  it("a paidAmountCents/invoiceStatus-only edit after the doc is NOT drift (payment lifecycle)", () => {
    const audits = [
      {
        createdAt: "2026-07-16T09:00:00Z",
        changes: JSON.stringify({
          before: { paidAmountCents: 0, invoiceStatus: "Sent" },
          after: { paidAmountCents: 200_000, invoiceStatus: "Paid" },
        }),
      },
    ];
    expect(evaluateLoad(baseFacts({ documents: [docNoParse], audits }))).toBeNull();
  });
  it("a malformed audit row is skipped (never throws) — no drift from garbage", () => {
    const audits = [{ createdAt: "2026-07-16T09:00:00Z", changes: "{broken json" }];
    expect(evaluateLoad(baseFacts({ documents: [docNoParse], audits }))).toBeNull();
  });
});

describe("evaluateLoad — mutual suppression + precedence (spec §4)", () => {
  it("gross-mismatch WINS when both a mismatch AND a post-doc edit exist", () => {
    // Parse-bearing doc says 200k, current is 20k (mismatch), AND a post-doc edit moved it.
    const docs = [doc({ parsedGrossCents: 200_000, createdAt: "2026-07-15T12:00:00Z" })];
    const audits = [
      {
        createdAt: "2026-07-16T09:00:00Z",
        changes: JSON.stringify({ before: { grossRate: 200_000 }, after: { grossRate: 20_000 } }),
      },
    ];
    const f = evaluateLoad(baseFacts({ currentGrossCents: 20_000, documents: docs, audits }));
    expect(f?.checkType).toBe("gross-mismatch"); // NOT post-doc-drift
  });
  it("when the edit converged back to the doc, NEITHER mismatch NOR drift fires", () => {
    const docs = [doc({ parsedGrossCents: 200_000, createdAt: "2026-07-15T12:00:00Z" })];
    const audits = [
      {
        createdAt: "2026-07-16T09:00:00Z",
        changes: JSON.stringify({ before: { grossRate: 20_000 }, after: { grossRate: 200_000 } }),
      },
    ];
    // current === doc gross → converged
    expect(evaluateLoad(baseFacts({ currentGrossCents: 200_000, documents: docs, audits }))).toBeNull();
  });
});

describe("evaluateLoad — fingerprint stability + change", () => {
  it("the same finding yields the SAME fingerprint (idempotent re-card guard)", () => {
    const facts = baseFacts({ currentGrossCents: 20_000, documents: [doc({ parsedGrossCents: 200_000, id: "d1" })] });
    expect(evaluateLoad(facts)?.fingerprint).toBe(evaluateLoad(facts)?.fingerprint);
  });
  it("a changed mismatch amount yields a DIFFERENT fingerprint (expire + re-card)", () => {
    const a = evaluateLoad(baseFacts({ currentGrossCents: 20_000, documents: [doc({ parsedGrossCents: 200_000, id: "d1" })] }));
    const b = evaluateLoad(baseFacts({ currentGrossCents: 30_000, documents: [doc({ parsedGrossCents: 200_000, id: "d1" })] }));
    expect(a?.fingerprint).not.toBe(b?.fingerprint);
  });
});

// ── v1.1: VIN + route identity checks ────────────────────────────────────────

const VIN_A = "1HGCM82633A004352"; // valid 17-char VIN
const VIN_B = "5NPE24AF1FH123456"; // a DIFFERENT valid VIN

/** A judgeable load carrying a system VIN + lane. */
function idFacts(over: Partial<LoadFacts> = {}): LoadFacts {
  return baseFacts({
    vin: VIN_A,
    origin: "Dallas, TX",
    destination: "Phoenix, AZ",
    // A parse-bearing doc that AGREES on money by default, so money findings don't
    // fire and we isolate the identity checks. currentGrossCents defaults to 200_000.
    documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })],
    ...over,
  });
}

/** The single finding of a given checkType from evaluateLoadFindings (or undefined). */
function findingOf(facts: LoadFacts, checkType: string) {
  return evaluateLoadFindings(facts).find((f) => f.checkType === checkType);
}

describe("evaluateLoadFindings — vin-mismatch", () => {
  it("grounds against every active canonical Vehicle, not only the flat primary mirror", () => {
    const f = findingOf(idFacts({
      vins: [VIN_A, VIN_B],
      documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B,
        parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })],
    }), "vin-mismatch");
    expect(f).toBeUndefined();
  });
  it("fires when both VINs are present + full-length + clearly different", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(f?.checkType).toBe("vin-mismatch");
    expect(f?.payload.systemVin).toBe(VIN_A);
    expect(f?.payload.docVin).toBe(VIN_B);
    expect(f?.fingerprint).toBe(`vin-mismatch:load1:${VIN_A}:${VIN_B}:d1`);
  });
  it("does NOT fire when the only difference is dashes/spaces/case (normalizes equal)", () => {
    const f = findingOf(idFacts({ vin: "1hgcm8-2633 a004352", documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when the system VIN is absent (one side missing → no card)", () => {
    const f = findingOf(idFacts({ vin: null, documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when the doc VIN is a PARTIAL (short) read — under-flag discipline", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: "1HGCM8263", parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when there is no parse-bearing doc to compare against", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: null, parsedVin: VIN_B })] }), "vin-mismatch");
    expect(f).toBeUndefined();
  });
  it("is exempt for a pre-cutoff (legacy) load", () => {
    const f = findingOf(idFacts({ loadCreatedAt: "2026-07-01T00:00:00Z", documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(f).toBeUndefined();
    expect(evaluateLoadFindings(idFacts({ loadCreatedAt: "2026-07-01T00:00:00Z" }))).toEqual([]);
  });
});

describe("evaluateLoadFindings — route-mismatch", () => {
  const bothDiff = [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Houston, TX", parsedDestination: "Denver, CO" })];

  it("fires only when BOTH endpoints disagree on city", () => {
    const f = findingOf(idFacts({ documents: bothDiff }), "route-mismatch");
    expect(f?.checkType).toBe("route-mismatch");
    expect(f?.payload.systemOrigin).toBe("Dallas, TX");
    expect(f?.payload.docOrigin).toBe("Houston, TX");
    expect(f?.payload.systemDestination).toBe("Phoenix, AZ");
    expect(f?.payload.docDestination).toBe("Denver, CO");
  });
  it("does NOT fire when only ONE endpoint differs (origin same, dest differs)", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedOrigin: "Dallas, TX", parsedDestination: "Denver, CO", parsedVin: VIN_A })] }), "route-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire on a STATE-only difference (same city, different state)", () => {
    // Both endpoints same city, only the state token differs → not a finding.
    const f = findingOf(idFacts({ origin: "Portland, OR", destination: "Springfield, IL", documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedOrigin: "Portland, ME", parsedDestination: "Springfield, MA", parsedVin: VIN_A })] }), "route-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire on formatting/case/whitespace variance (normalizes equal)", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedOrigin: " dallas ,  tx ", parsedDestination: "PHOENIX, az", parsedVin: VIN_A })] }), "route-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when one endpoint is absent on the doc (ambiguous → no card)", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedOrigin: "Houston, TX", parsedDestination: null, parsedVin: VIN_A })] }), "route-mismatch");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when the system origin is absent (one side missing)", () => {
    const f = findingOf(idFacts({ origin: null, documents: bothDiff }), "route-mismatch");
    expect(f).toBeUndefined();
  });
});

describe("evaluateLoadFindings — additivity + coexistence", () => {
  it("a gross-mismatch AND a vin-mismatch fire together (both cards on one load)", () => {
    const facts = idFacts({
      currentGrossCents: 20_000, // ≠ doc 200_000 → gross-mismatch
      documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })],
    });
    const types = evaluateLoadFindings(facts).map((f) => f.checkType).sort();
    expect(types).toEqual(["gross-mismatch", "vin-mismatch"]);
  });
  it("a no-doc load yields ONLY no-doc (no parse-bearing doc → no identity checks)", () => {
    const types = evaluateLoadFindings(baseFacts({ documents: [] })).map((f) => f.checkType);
    expect(types).toEqual(["no-doc"]);
  });
  it("a fully-agreeing load yields NO findings", () => {
    expect(evaluateLoadFindings(idFacts())).toEqual([]);
  });
  it("an evidence-kind POD with an incidental dollar figure fires NO false gross-mismatch (F1)", () => {
    // The load's real rate is 200_000; the POD carries a $50 lumper fee (5_000 cents)
    // The parser emitted it as grossRate. This POD (kind "evidence") must be ignored — an
    // evidence doc is NEVER a comparand, whatever surface it arrived on.
    const facts = baseFacts({
      currentGrossCents: 200_000,
      documents: [doc({ id: "pod", kind: "evidence", parsedGrossCents: 5_000 })],
    });
    expect(evaluateLoad(facts)).toBeNull();
    expect(evaluateLoadFindings(facts)).toEqual([]);
  });
  it("an evidence-kind BOL with a stray VIN/lane fires NO false vin/route card (F1)", () => {
    // A BOL photo whose OCR emitted a different VIN + lane than the load. Not a comparand.
    const facts = idFacts({
      documents: [doc({ id: "bol", kind: "evidence", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Houston, TX", parsedDestination: "Denver, CO" })],
    });
    expect(evaluateLoadFindings(facts)).toEqual([]);
  });
  it("a RATECON-kind manual-attach IS a comparand — the owner's no-doc→attach-ratecon journey (F1)", () => {
    // The driving use case: a no-doc load gets its ratecon attached via the drawer and
    // declared "ratecon". It MUST then money/VIN/route-verify (source is manual-attach,
    // but kind is the truth). Here the attached ratecon disagrees on gross + VIN + lane.
    const facts = idFacts({
      currentGrossCents: 200_000,
      documents: [doc({ id: "rc", kind: "ratecon", parsedGrossCents: 250_000, parsedVin: VIN_B, parsedOrigin: "Houston, TX", parsedDestination: "Denver, CO" })],
    });
    const types = evaluateLoadFindings(facts).map((f) => f.checkType).sort();
    expect(types).toEqual(["gross-mismatch", "route-mismatch", "vin-mismatch"]);
  });
  it("the vin fingerprint is stable across re-eval and changes when the doc VIN changes", () => {
    const a = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    const b = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(a?.fingerprint).toBe(b?.fingerprint);
    const c = findingOf(idFacts({ vin: "1HGCM82633A999999", documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_B, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ" })] }), "vin-mismatch");
    expect(c?.fingerprint).not.toBe(a?.fingerprint);
  });
});

describe("evaluateLoadFindings — parse-unconfirmed (v1.2)", () => {
  it("fires on an EXPLICIT gross=false (the parser's rate not in the doc's text)", () => {
    const f = findingOf(
      idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: false })] }),
      "parse-unconfirmed"
    );
    expect(f?.checkType).toBe("parse-unconfirmed");
    expect(f?.payload.unconfirmedFields).toEqual(["gross"]);
    expect(f?.fingerprint).toBe("parse-unconfirmed:load1:gross:d1");
    expect(f?.reasoning).toMatch(/could not be found in the document/i);
  });
  it("fires on an EXPLICIT vin=false, and lists BOTH when both are false", () => {
    const vinOnly = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyVinConfirmed: false })] }), "parse-unconfirmed");
    expect(vinOnly?.payload.unconfirmedFields).toEqual(["vin"]);
    const both = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: false, verifyVinConfirmed: false })] }), "parse-unconfirmed");
    expect(both?.payload.unconfirmedFields).toEqual(["gross", "vin"]);
    expect(both?.fingerprint).toBe("parse-unconfirmed:load1:gross,vin:d1");
  });
  it("does NOT fire when verification is CONFIRMED (true) — the happy path", () => {
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: true, verifyVinConfirmed: true })] }), "parse-unconfirmed");
    expect(f).toBeUndefined();
  });
  it("does NOT fire when verification is NULL/absent (couldn't check → under-flag)", () => {
    // Default doc has no verify* fields → undefined → never a card.
    expect(findingOf(idFacts(), "parse-unconfirmed")).toBeUndefined();
    // Explicit null is likewise never a failure.
    const f = findingOf(idFacts({ documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: null, verifyVinConfirmed: null })] }), "parse-unconfirmed");
    expect(f).toBeUndefined();
  });
  it("does NOT fire on an EVIDENCE-kind doc even with gross=false (F1 — not a comparand)", () => {
    const f = findingOf(baseFacts({ documents: [doc({ id: "pod", kind: "evidence", parsedGrossCents: 5_000, verifyGrossConfirmed: false })] }), "parse-unconfirmed");
    expect(f).toBeUndefined();
  });
  it("is exempt for a pre-cutoff (legacy) load", () => {
    const f = findingOf(idFacts({ loadCreatedAt: "2026-07-01T00:00:00Z", documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: false })] }), "parse-unconfirmed");
    expect(f).toBeUndefined();
  });
  it("replaces a money mismatch when the source explicitly disproves the parsed gross", () => {
    const facts = idFacts({
      currentGrossCents: 20_000, // ≠ doc 200_000 → gross-mismatch
      documents: [doc({ id: "d1", parsedGrossCents: 200_000, parsedVin: VIN_A, parsedOrigin: "Dallas, TX", parsedDestination: "Phoenix, AZ", verifyGrossConfirmed: false })],
    });
    const types = evaluateLoadFindings(facts).map((f) => f.checkType).sort();
    expect(types).toEqual(["parse-unconfirmed"]);
  });
});

describe("verify check-type registry — parse-unconfirmed is wired", () => {
  it("parse-unconfirmed is a canonical check type with its action verb", () => {
    expect(VERIFY_CHECK_TYPES).toContain("parse-unconfirmed");
    expect(VERIFY_ACTION_TYPE["parse-unconfirmed"]).toBe("verify_parse_unconfirmed");
  });
});
