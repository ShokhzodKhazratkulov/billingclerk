import { describe, it, expect } from "vitest";
import { stripQuotedReply } from "./quoted-reply";

describe("stripQuotedReply (precision-v2)", () => {
  it("CRITICAL FIXTURE (Roadana): strips OUR OWN quoted chase so no evidence lines survive", () => {
    // The live corpus Roadana reply quotes our chase email containing '#31422-09568 $ 525.00'.
    // After stripping, none of the '>' lines OR the 'at … wrote:' marker region survive.
    const body = [
      "Hello,",
      "",
      "The paperwork was just received. Once processed check your Triumph Pay account.",
      "",
      "Thank you,",
      "Sarah Harger",
      "",
      "at July 9, 2026 4:01 PMjkxlogistics@gmail.com wrote:",
      "> Hi team,",
      "> Can you please update us with the status for payment as soon as possible:",
      "> #31422-09568     $      525.00",
      "> #31414-60575     $      525.00",
      "> --",
      "> Joe Khan",
    ].join("\n");
    const cleaned = stripQuotedReply(body);
    expect(cleaned).not.toContain("31422-09568");
    expect(cleaned).not.toContain("525.00");
    expect(cleaned).not.toContain("wrote:");
    expect(cleaned).toContain("Sarah Harger"); // our-side reply kept
  });

  it("cuts at a standard 'On <date> <who> wrote:' attribution", () => {
    const body = "Thanks, paid it.\n\nOn Mon, Jul 7, 2026 at 9:00 AM John Doe <j@x.com> wrote:\n> #999 $100.00";
    const cleaned = stripQuotedReply(body);
    expect(cleaned).toBe("Thanks, paid it.");
  });

  it("strips stray '>'-prefixed lines even without an attribution header", () => {
    const body = "New note here\n> quoted #123 $50.00\n> more quote";
    expect(stripQuotedReply(body)).toBe("New note here");
  });

  it("cuts at a forwarded-message separator", () => {
    const body = "See below.\n-----Original Message-----\nFrom: broker\n#777 $77.00";
    expect(stripQuotedReply(body)).toBe("See below.");
  });

  it("CAPTURED FIXTURE (Direct Connect Logistix): cuts an OUTLOOK 'From:/Sent:/To:' header block", () => {
    // Billing audit 2026-08-17: the reply carries NO ">" markers and NO "wrote:" attribution —
    // only Outlook's header block — so our own dunning line survived into extraction and the
    // free-text adapter fabricated a $450 payment claim for an invoice this very email says is
    // unpaid. Everything from "From:" down is the quoted original.
    const body = [
      "5682436 paperwork was received 8/4. Please check your triumph pay account.",
      "",
      "DCL Operations",
      "",
      "From: JKX Logistics <jkxlogistics@gmail.com>",
      "Sent: Friday, August 7, 2026 6:12 PM",
      "To: DCL Operations <operations@directconnectlogistix.com>",
      "Subject: EXTERNAL: Unpaid invoice notice — $950.00 past due to JKX Logistics LLC",
      "",
      "  - Load 5682436: $450.00, due Jul 17, 2026",
      "  - Invoice INV-202608-0026: $500.00, due Jul 24, 2026",
    ].join("\n");
    const cleaned = stripQuotedReply(body);
    expect(cleaned).not.toContain("450.00");
    expect(cleaned).not.toContain("Unpaid invoice notice");
    expect(cleaned).toContain("paperwork was received"); // the payer's own words survive
  });

  it("does NOT cut on a bare 'From:' line that no Sent:/To: block corroborates", () => {
    // A remittance body legitimately prints "From <city>" / "From: <payer>" address cells; the
    // block must be corroborated or a real payment document would be truncated to nothing.
    const body = [
      "Payment Remittance Advice",
      "From: Cox Automotive",
      "Invoice 10638856130  400.00",
      "TOTAL 400.00",
    ].join("\n");
    expect(stripQuotedReply(body)).toBe(body);
  });

  it("leaves a body with no quote marks unchanged", () => {
    const body = "Payment was sent, $1,200.00 for order #575112.";
    expect(stripQuotedReply(body)).toBe(body);
  });

  it("is total: null/blank → empty string; idempotent", () => {
    expect(stripQuotedReply(null)).toBe("");
    expect(stripQuotedReply("   ")).toBe("");
    const body = "hi\nOn x y wrote:\n> q";
    expect(stripQuotedReply(stripQuotedReply(body))).toBe(stripQuotedReply(body));
  });

  it("does NOT over-cut a sentence that merely contains the word 'wrote' mid-line", () => {
    const body = "I wrote the check yesterday and mailed it.\nAll set.";
    expect(stripQuotedReply(body)).toBe(body);
  });
});
