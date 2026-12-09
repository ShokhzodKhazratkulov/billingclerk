import { describe, expect, it } from "vitest";
import {
  compareRows,
  dayEndExclusiveUTC,
  dayStartUTC,
  exceptionBucket,
  matchesSearch,
  type EvidenceQueueRow,
} from "./evidence-queue";

function row(overrides: Partial<EvidenceQueueRow>): EvidenceQueueRow {
  return {
    id: "ev:1",
    kind: "evidence",
    receivedAt: "2026-08-01T00:00:00.000Z",
    sender: null,
    subject: null,
    payerLabel: null,
    claimedRef: null,
    amountCents: null,
    parsedBy: "adapter:test",
    evidenceDate: null,
    datePlausibility: "absent",
    status: "unmatched",
    method: "email",
    matchedFinancialsId: null,
    billingHref: null,
    emailHref: null,
    originalHref: null,
    linkedLoadNumber: null,
    agentActionId: null,
    hasOriginal: false,
    ...overrides,
  };
}

describe("exceptionBucket", () => {
  it("puts unresolved statuses (including expired-unreviewed) ahead of resolved ones", () => {
    expect(exceptionBucket("unmatched")).toBe(0);
    expect(exceptionBucket("held")).toBe(0);
    expect(exceptionBucket("needs_review")).toBe(0);
    expect(exceptionBucket("expired")).toBe(0);
    expect(exceptionBucket("matched")).toBe(1);
    expect(exceptionBucket("consumed")).toBe(1);
    expect(exceptionBucket("not_billing")).toBe(1);
    expect(exceptionBucket("source_unavailable")).toBe(1);
  });
});

describe("compareRows (the default exceptions-first ranking)", () => {
  it("ranks an exception ahead of a resolved row regardless of amount", () => {
    const resolved = row({ status: "matched", amountCents: 100_000 });
    const exception = row({ status: "unmatched", amountCents: 100 });
    const sorted = [resolved, exception].sort(compareRows);
    expect(sorted[0]).toBe(exception);
  });

  it("ranks an expired-unreviewed needs-review row as an exception too (finding 1)", () => {
    const resolved = row({ status: "matched", amountCents: 100_000 });
    const expired = row({ status: "expired", amountCents: null });
    const sorted = [resolved, expired].sort(compareRows);
    expect(sorted[0]).toBe(expired);
  });

  it("within a bucket, ranks the larger amount first", () => {
    const small = row({ status: "held", amountCents: 500 });
    const large = row({ status: "held", amountCents: 2_370_000 });
    const sorted = [small, large].sort(compareRows);
    expect(sorted[0]).toBe(large);
  });

  it("treats a null amount ('none extracted') as lower priority than any real amount", () => {
    const none = row({ status: "needs_review", amountCents: null });
    const some = row({ status: "unmatched", amountCents: 1 });
    const sorted = [none, some].sort(compareRows);
    expect(sorted[0]).toBe(some);
  });

  it("on a tie (same amount, or both null), ranks the OLDER row first", () => {
    const older = row({ status: "held", amountCents: 5_000, receivedAt: "2026-07-01T00:00:00.000Z" });
    const newer = row({ status: "held", amountCents: 5_000, receivedAt: "2026-08-01T00:00:00.000Z" });
    const sorted = [newer, older].sort(compareRows);
    expect(sorted[0]).toBe(older);

    const olderNull = row({ status: "needs_review", amountCents: null, receivedAt: "2026-07-01T00:00:00.000Z" });
    const newerNull = row({ status: "needs_review", amountCents: null, receivedAt: "2026-08-01T00:00:00.000Z" });
    const sortedNull = [newerNull, olderNull].sort(compareRows);
    expect(sortedNull[0]).toBe(olderNull);
  });
});

describe("dayStartUTC / dayEndExclusiveUTC", () => {
  it("parses a valid YYYY-MM-DD as UTC midnight, end exclusive one day later", () => {
    const start = dayStartUTC("2026-08-11");
    const end = dayEndExclusiveUTC("2026-08-11");
    expect(start?.toISOString()).toBe("2026-08-11T00:00:00.000Z");
    expect(end?.toISOString()).toBe("2026-08-12T00:00:00.000Z");
  });

  it("rejects a malformed day string rather than guessing", () => {
    expect(dayStartUTC("2026-8-11")).toBeNull();
    expect(dayStartUTC("not-a-date")).toBeNull();
    expect(dayStartUTC("")).toBeNull();
    expect(dayEndExclusiveUTC("garbage")).toBeNull();
  });
});

describe("matchesSearch", () => {
  it("matches case-insensitively across any of the given haystacks", () => {
    expect(matchesSearch("acertus", "billing@ACERTUSdelivers.com", null)).toBe(true);
    expect(matchesSearch("acertus", null, "Payment Remittance")).toBe(false);
  });

  it("never matches when every haystack is null", () => {
    expect(matchesSearch("anything", null, null)).toBe(false);
  });
});
