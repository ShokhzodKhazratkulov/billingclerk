import { describe, expect, it } from "vitest";
import { assertAutonomousParseCandidate } from "./parse-review";
import type { ParsedDocument } from "@/lib/validation";
import type { ParseQualityMetadata } from "@/lib/ingestion/parsed-document-normalization";

const candidate: ParsedDocument & { parseQuality: ParseQualityMetadata } = { paymentMethod: "BILL", grossRate: 100, parseQuality: {
  version: 1, status: "ready", score: 12, maxScore: 18, issueCodes: [], candidateCount: 2, fallbackAttempted: true,
} };

describe("autonomous payment review admission", () => {
  it.each<Partial<ParsedDocument>>([
    { paymentMethodCandidates: ["BILL", "COD"] },
    { paymentTerms: "COP" },
  ])("refuses conflicting payment evidence: %j", (evidence) => {
    expect(() => assertAutonomousParseCandidate({ ...candidate, ...evidence })).toThrow("conflicting payment instructions");
  });
});
