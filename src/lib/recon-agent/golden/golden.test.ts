/**
 * Golden corpus (PR-4) — the REGRESSION LOCK. Replays EVERY fixture in ./fixtures/*.txt
 * through the REAL PURE pipeline and asserts the manifest's expected drafts / zero-yield /
 * veto / digest, plus the PR-3 guard verdicts. This is the grade-D fix: the adapter unit
 * tests use SYNTHETIC fixtures built from format descriptions; this suite replays the REAL
 * captured bytes (PII-redacted) so real format drift fails CI instead of prod.
 *
 * THE PIPELINE MIRRORED HERE (intake.ts, PURE segment only — no db/LLM/network):
 *   stripQuotedReply(raw)  →  isDeclineNoticeBlob? (return 0)  →  dispatchAdapters
 *     →  applyAmountGuards (guard 1 verbatim + guard 2 line-sum)  →  compare to manifest.
 * The LLM fallback is NEVER called (a zero-adapter case asserts ZERO adapter drafts — exactly
 * the point where prod escalates to the OpenRouter Gemini fallback; CI has no key + no network).
 *
 * A "known-issue" case asserts today's (documented-WRONG) output so the suite stays green; its
 * manifest note is the standing to-do. A future fix that corrects the behavior will fail this
 * assertion — the signal to flip the manifest to the right answer and drop the known-issue tag.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";
import { stripQuotedReply } from "@/lib/recon-agent/quoted-reply";
import { amountAppearsVerbatim } from "@/lib/recon-agent/verbatim-amount";
import { lineSumMismatch, readStatedTotalCents } from "@/lib/recon-agent/line-sum";
import {
  isDeclineNoticeBlob,
  classifyNegativeDocument,
  parseTriumphPayDigest,
  triumphPayDigestHasPayment,
} from "@/lib/recon-agent/noise-classify";
import { scanForInjection } from "@/lib/recon-agent/injection-scan";
import { computeEmailAuthVerdict } from "@/lib/recon-agent/email-auth";
import type { EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import { GOLDEN_CASES, type ExpectedDraft } from "@/lib/recon-agent/golden/manifest";
import { findRedactionViolations, redactPii } from "@/lib/recon-agent/golden/redact";

const FIXTURES_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures");

function readFixture(file: string): string {
  return readFileSync(join(FIXTURES_DIR, file), "utf-8");
}

/**
 * Run the PURE intake pipeline over one blob EXACTLY as intake.ts does (minus db/LLM):
 *  1. stripQuotedReply
 *  2. dispatchAdapters (the deterministic adapters; the free-text adapter self-vetoes any
 *     negative document, so a headline decline/void/chargeback/quote/failure yields [] here)
 *  3. NEGATIVE-DOCUMENT veto (PR-5): if the adapters returned [], intake gates the LLM fallback
 *     on classifyNegativeDocument(clean).negative. The golden test never calls the LLM, so this
 *     only affects the `negativeClass` we surface for assertion — the drafts are already [].
 *  4. applyAmountGuards (guard 2 line-sum taints the whole blob; guard 1 verbatim per row).
 * Returns the guarded drafts + the classifier verdict (never mutates the modules). This mirrors
 * intake.applyAmountGuards VERBATIM (that fn is not exported; the two guards it calls ARE).
 */
function runPipeline(raw: string): {
  clean: string;
  drafts: (EvidenceDraft & { amountUnverified: boolean })[];
  declined: boolean;
  negativeClass: string | null;
  injectionSuspicious: boolean;
  emailAuthDowngrade: boolean;
} {
  const clean = stripQuotedReply(raw);
  const negativeClass = classifyNegativeDocument(clean).class;
  const drafts = dispatchAdapters(clean);
  const blobTainted = lineSumMismatch(
    drafts.map((d) => ({ amountCents: d.amountCents, statedTotalCents: readStatedTotalCents(d.rawExtract) }))
  );
  const guarded = drafts.map((d) => {
    const g1Fails = d.amountCents != null && !amountAppearsVerbatim(d.amountCents, clean);
    return { ...d, amountUnverified: blobTainted || g1Fails };
  });
  // PR-7 provenance verdicts, mirrored from Gmail intake: the injection pre-scan reads the RAW
  // fixture as both text and html (so a fixture carrying inline HTML markup — the hidden-div
  // attack — exercises the hidden-content detector); the email-auth verdict reads the fixture's
  // Authentication-Results + From header lines (only the auth-carrying fixtures have them).
  const injection = scanForInjection({ text: raw, html: raw });
  const authHeader = /^authentication-results:\s*(.+)$/im.exec(raw)?.[1] ?? "";
  const fromDomain = /^from:[^\n]*@([^\s>]+)/im.exec(raw)?.[1] ?? "";
  const emailAuth = computeEmailAuthVerdict({ authResultsHeader: authHeader, fromDomain });
  return {
    clean,
    drafts: guarded,
    declined: isDeclineNoticeBlob(clean),
    negativeClass,
    injectionSuspicious: injection.suspicious,
    emailAuthDowngrade: emailAuth.downgrade,
  };
}

/** Project a guarded draft to the manifest's ExpectedDraft shape (the money-load-bearing +
 *  guard fields only; rawExtract is audit metadata, not asserted). */
function project(d: EvidenceDraft & { amountUnverified: boolean }): ExpectedDraft {
  return {
    payerLabel: d.payerLabel,
    claimedRef: d.claimedRef,
    amountCents: d.amountCents,
    evidenceDate: d.evidenceDate,
    parsedBy: d.parsedBy,
    amountUnverified: d.amountUnverified,
  };
}

describe("golden corpus — every real captured email replayed through the pure pipeline", () => {
  // Guardrail: the manifest and the fixtures directory must stay in lockstep (a committed
  // fixture with no manifest row, or a manifest row with no fixture, is a corpus rot bug).
  it("manifest ↔ fixtures are 1:1 (no orphan fixture, no dangling manifest row)", () => {
    const fixtureFiles = new Set(readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".txt")));
    const manifestFiles = new Set(GOLDEN_CASES.map((c) => c.file));
    const orphanFixtures = [...fixtureFiles].filter((f) => !manifestFiles.has(f));
    const danglingRows = [...manifestFiles].filter((f) => !fixtureFiles.has(f));
    expect({ orphanFixtures, danglingRows }).toEqual({ orphanFixtures: [], danglingRows: [] });
    expect(GOLDEN_CASES.length).toBe(fixtureFiles.size);
  });

  for (const c of GOLDEN_CASES) {
    it(`[${c.category}${c.status === "known-issue" ? " • KNOWN-ISSUE" : ""}] ${c.file}`, () => {
      const raw = readFixture(c.file);
      const { clean, drafts, declined, negativeClass, injectionSuspicious, emailAuthDowngrade } =
        runPipeline(raw);

      // stripQuotedReply expectation (a reply that quotes an earlier message).
      if (c.stripChanges != null) {
        expect(clean !== raw.replace(/\s+$/, "")).toBe(c.stripChanges);
      }

      // decline-notice veto (intake returns 0 rows on a headline decline).
      expect(declined).toBe(c.decline === true);

      // NEGATIVE-DOCUMENT classifier verdict (PR-5): when the case declares a negativeDocClass,
      // assert the headline-anchored classifier returns exactly it (a class string for a negative
      // document → 0 adapter drafts + LLM-fallback veto in intake; null for an adversarial
      // POSITIVE → the paid lines below must still parse, proving the veto does NOT over-reach).
      if (c.negativeDocClass !== undefined) {
        expect(negativeClass).toBe(c.negativeDocClass);
      }

      // PR-7 INJECTION pre-scan verdict: an attack fixture flags (true) AND still yields its paid
      // draft below (collection-first — the matcher caps, never drops); an adversarial POSITIVE
      // control carrying legit remittance language stays clean (false). Asserted only when the case
      // declares an expectation (the whole-corpus false-positive sweep lives in injection-scan.test).
      if (c.injectionSuspicious !== undefined) {
        expect(injectionSuspicious).toBe(c.injectionSuspicious);
      }

      // PR-7 EMAIL-AUTH downgrade verdict: a dmarc=fail spoofed-From lookalike downgrades (true);
      // a dmarc=pass aligned remittance does not (false). Asserted only when the case carries auth
      // headers.
      if (c.emailAuthDowngrade !== undefined) {
        expect(emailAuthDowngrade).toBe(c.emailAuthDowngrade);
      }

      // The exact drafts (payerLabel, claimedRef, amountCents, evidenceDate, parsedBy) AND the
      // PR-3 guard verdict (amountUnverified) — the money truth locked against regression.
      expect(drafts.map(project)).toEqual(c.drafts);

      // TriumphPay digest expectation (a daily aggregate — NEVER an evidence row).
      if (c.digest) {
        const digest = parseTriumphPayDigest(clean);
        expect(digest).not.toBeNull();
        expect(digest).toMatchObject({
          paidDollars: c.digest.paidDollars,
          invoiceCount: c.digest.invoiceCount,
        });
        expect(triumphPayDigestHasPayment(digest)).toBe(c.digest.hasPayment);
        // A digest must not also yield adapter evidence rows (the grand-total-anchor trap).
        expect(drafts).toHaveLength(0);
      }
    });
  }
});

describe("golden corpus — a fabricated/mis-mapped amount is flagged amountUnverified (PR-3)", () => {
  // Every draft the manifest marks amountUnverified must ACTUALLY fail a value-level guard on
  // the real fixture text — proving the guard, not just the label. (Guard 1 verbatim OR guard 2
  // line-sum; the cox-csv known-issue is a guard-1 comma-boundary flag, the acv-mismatch is
  // guard-2.) And a verified draft's amount MUST appear verbatim.
  for (const c of GOLDEN_CASES) {
    const flagged = c.drafts.filter((d) => d.amountUnverified && d.amountCents != null);
    const verified = c.drafts.filter((d) => !d.amountUnverified && d.amountCents != null);
    if (flagged.length === 0 && verified.length === 0) continue;
    it(`${c.file}: guard verdicts match the amounts' verbatim grounding`, () => {
      const { clean } = runPipeline(readFixture(c.file));
      const blobTainted = lineSumMismatch(
        dispatchAdapters(clean).map((d) => ({
          amountCents: d.amountCents,
          statedTotalCents: readStatedTotalCents(d.rawExtract),
        }))
      );
      for (const v of verified) {
        // A verified row's amount is grounded verbatim in the source (and the blob isn't tainted).
        expect(amountAppearsVerbatim(v.amountCents as number, clean) && !blobTainted).toBe(true);
      }
      for (const f of flagged) {
        // A flagged row fails at least one guard: NOT verbatim OR the blob line-sum is tainted.
        expect(!amountAppearsVerbatim(f.amountCents as number, clean) || blobTainted).toBe(true);
      }
    });
  }
});

describe("golden corpus — REDACTION SANITY (no PII leaked into a committed fixture)", () => {
  const fixtureFiles = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".txt"));

  it("has fixtures to check", () => {
    expect(fixtureFiles.length).toBeGreaterThan(40);
  });

  for (const file of fixtureFiles) {
    it(`${file}: no email outside example.com, no real phone number`, () => {
      const text = readFixture(file);
      const violations = findRedactionViolations(text);
      // Report the actual leak(s) in the failure message so a bad harvest is obvious.
      expect(violations).toEqual([]);
    });
  }

  it("no residual real-person names from the captured corpus", () => {
    // The known real names in the source set — none may survive in ANY fixture (all → JOHN_DOE_N).
    const REAL_NAMES = /\b(Aryana|Robles|Katrina Randall|Angela Humphrey|Jeffrey Vaneekhoven|Sheree Stichler|Victoria Blount|Adriana Claus|Sarah Harger|Brin Baitman|Joe Khan|Kylie|Sheila)\b/;
    const leaks: string[] = [];
    for (const file of fixtureFiles) {
      if (REAL_NAMES.test(readFixture(file))) leaks.push(file);
    }
    expect(leaks).toEqual([]);
  });
});

// ── MONEY-PRESERVATION REGRESSION (audit 2026-08-03) ─────────────────────────────────────
// redact.ts promises money amounts pass through VERBATIM. The inline-address matcher broke
// that promise on the real PAL remittance: with a company name between the amount and the
// street, the match began at the amount's own trailing "00" and swallowed it, so the
// harvested fixture's total no longer footed its own rows. Only the line-sum guard noticed —
// the harvest's own equality check did not, because it compared drafts without rawExtract.
describe("redactPii — a money amount is never eaten by the address matcher", () => {
  it("preserves the amount when a company name sits between it and the street address", () => {
    const raw = "Deposit Amount: 4,687.00 JKX LOGISTICS LLC 1661 Lincoln Hwy Langhorne, PA 19047 USA";
    const out = redactPii(raw);
    expect(out).toContain("4,687.00");
    expect(out).not.toContain("1661 Lincoln Hwy");
  });

  it("still redacts an address in a number-free context", () => {
    expect(redactPii("Ship to 1661 Lincoln Hwy Langhorne, PA 19047")).not.toContain("1661 Lincoln Hwy");
  });

  it("preserves an amount immediately followed by an address (no company between)", () => {
    expect(redactPii("Total: 1,234.00 1661 Lincoln Hwy Langhorne, PA 19047")).toContain("1,234.00");
  });
});

// ── BANK ACCOUNT NUMBERS (billing audit 2026-09-10, D-2026-0910-27) ─────────────────────────
// A scanned cheque copy carries its payer's MICR line — routing AND account number. The harvest
// of the Miracle cheque produced a "clean" fixture that still held both.
describe("redactPii — a cheque's bank numbers and its clerk never reach a fixture", () => {
  const stub = "CHECK# 8663 DATE 04/07/26 AMOUNT $450.00 ⑈008663⑈⑆071000288⑆ 3323821 CREATED BY: CANDREWS LOAD ID 11312483";

  it("zeroes the MICR line digit for digit and names no clerk, but keeps the money, the ref and the cheque number", () => {
    const out = redactPii(stub);
    expect(out).toContain("⑈000000⑈⑆000000000⑆ 0000000");
    expect(out).not.toContain("3323821");
    expect(out).not.toContain("CANDREWS");
    expect(out).toContain("$450.00");
    expect(out).toContain("LOAD ID 11312483");
    expect(out).toContain("CHECK# 8663");
    expect(redactPii(out)).toBe(out); // idempotent
  });

  it("zeroes a labelled account number, grouped or not, and leaves a masked one and a bare routing number", () => {
    expect(redactPii("Account No. 3323821")).toBe("Account No. 0000000");
    expect(redactPii("Account number: 3830 2352 4811 JKX LOGISTICS LLC")).toBe("Account number: 0000 0000 0000 JKX LOGISTICS LLC");
    expect(findRedactionViolations("Account number: 3830 2352 4811").map((v) => v.kind)).toEqual(["bank"]);
    expect(redactPii("Account Number (last 4 digits):  ····4811")).toBe("Account Number (last 4 digits):  ····4811");
    expect(redactPii("routing 021000322, account ****5678")).toBe("routing 021000322, account ****5678");
  });

  it("never reaches past the MICR line, and names no company as a clerk", () => {
    const out = redactPii("AMOUNT $1,475.35\n⑈008663⑈⑆071000288⑆ 3323821\n47757 04/07/26");
    expect(out).toBe("AMOUNT $1,475.35\n⑈000000⑈⑆000000000⑆ 0000000\n47757 04/07/26");
    expect(redactPii("AMOUNT $1,475.35 ⑈008663⑈")).toBe("AMOUNT $1,475.35 ⑈000000⑈");
    expect(redactPii("Payment approved by Montway Auto Transport")).toBe("Payment approved by Montway Auto Transport");
    expect(redactPii("Created by: Syngin")).toBe("Created by: Syngin");
  });

  it("flags an unredacted MICR line or account number as a violation", () => {
    expect(findRedactionViolations(stub).map((v) => v.kind)).toContain("bank");
    expect(findRedactionViolations("Acct #: 000123456").map((v) => v.kind)).toEqual(["bank"]);
    expect(findRedactionViolations(redactPii(stub))).toEqual([]);
  });
});
