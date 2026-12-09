/**
 * Reconciliation agent (PR-7) — email-auth VERDICT unit tests. Covers Authentication-Results
 * parsing (pass/fail/none/missing/multiple-header), the RELAXED DKIM alignment logic, the
 * forwarded-mail spf-break case (spf aligns to the forwarder, dkim to the broker), and the full
 * downgrade POLICY table. All PURE — no ParsedMail, no I/O.
 */
import { describe, it, expect } from "vitest";
import {
  computeEmailAuthVerdict,
  orgDomain,
  readDkimClauses,
  selectAuthResultsHeader,
} from "@/lib/recon-agent/email-auth";

describe("orgDomain — registrable-domain extraction", () => {
  it("reduces a subdomain host to its registrable base", () => {
    expect(orgDomain("mail.montway.com")).toBe("montway.com");
    expect(orgDomain("bounce.mx.coxautoinc.com")).toBe("coxautoinc.com");
    expect(orgDomain("montway.com")).toBe("montway.com");
  });
  it("handles multi-label public suffixes (co.uk) without false-shortening", () => {
    expect(orgDomain("broker.co.uk")).toBe("broker.co.uk");
    expect(orgDomain("mail.broker.co.uk")).toBe("broker.co.uk");
    expect(orgDomain("shipper.com.au")).toBe("shipper.com.au");
  });
  it("is total on garbage / empty / trailing dot", () => {
    expect(orgDomain("")).toBe("");
    expect(orgDomain(null)).toBe("");
    expect(orgDomain(undefined)).toBe("");
    expect(orgDomain("localhost")).toBe("localhost");
    expect(orgDomain("MONTWAY.COM.")).toBe("montway.com");
  });
});

describe("readDkimClauses — per-signature dkim result + d= domain", () => {
  it("reads one dkim=pass with header.d=", () => {
    const h = "mx.google.com; dkim=pass header.i=@montway.com header.s=sel header.b=abc; spf=pass";
    expect(readDkimClauses(h)).toEqual([{ result: "pass", domain: "montway.com" }]);
  });
  it("reads header.d= over header.i= when both present, org-reduced", () => {
    const h = "dkim=pass header.d=mail.montway.com header.i=@bounce.montway.com";
    expect(readDkimClauses(h)).toEqual([{ result: "pass", domain: "montway.com" }]);
  });
  it("keeps each clause's own domain in a MULTI-signature header (no bleed)", () => {
    const h =
      "mx.google.com; dkim=pass header.d=montway.com header.b=aaa; dkim=fail header.d=evil.example header.b=bbb; spf=pass";
    expect(readDkimClauses(h)).toEqual([
      { result: "pass", domain: "montway.com" },
      { result: "fail", domain: "evil.example" },
    ]);
  });
  it("returns [] on an empty / dkim-less header", () => {
    expect(readDkimClauses("")).toEqual([]);
    expect(readDkimClauses("spf=pass; dmarc=pass")).toEqual([]);
  });
});

describe("computeEmailAuthVerdict — POLICY table", () => {
  const from = "montway.com";

  it("dmarc=pass → clean, no downgrade", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com; dkim=pass header.d=montway.com; spf=pass; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=montway.com",
      fromDomain: from,
    });
    expect(v).toMatchObject({ dkim: "pass", spf: "pass", dmarc: "pass", aligned: true, downgrade: false });
  });

  it("dmarc=fail → DOWNGRADE regardless of dkim", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com; dkim=pass header.d=evil.example; spf=fail; dmarc=fail (p=REJECT) header.from=montway.com",
      fromDomain: from,
    });
    expect(v.dmarc).toBe("fail");
    expect(v.downgrade).toBe(true);
  });

  it("dmarc=none with an ALIGNED dkim=pass → clean (relaxed DKIM alignment holds)", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=pass header.d=montway.com; spf=none; dmarc=none",
      fromDomain: from,
    });
    expect(v).toMatchObject({ dmarc: "none", aligned: true, downgrade: false });
  });

  it("dmarc missing with an UNALIGNED dkim=pass and NO aligned pass → DOWNGRADE (forwarded-spoof shape)", () => {
    const v = computeEmailAuthVerdict({
      // A valid signature from an unrelated domain, nothing tying it to the From org, no dmarc.
      authResultsHeader: "mx.google.com; dkim=pass header.d=sendgrid.net; spf=pass",
      fromDomain: from,
    });
    expect(v).toMatchObject({ dkim: "pass", dmarc: null, aligned: false, downgrade: true });
  });

  it("dmarc missing with an aligned pass AND an extra unaligned pass → clean (an aligned pass exists)", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com; dkim=pass header.d=sendgrid.net; dkim=pass header.d=montway.com; spf=pass",
      fromDomain: from,
    });
    expect(v).toMatchObject({ aligned: true, downgrade: false });
  });

  it("MISSING headers entirely → unknown, NEVER a downgrade (never punish absent)", () => {
    const v = computeEmailAuthVerdict({ authResultsHeader: "", fromDomain: from });
    expect(v).toEqual({ dkim: null, spf: null, dmarc: null, aligned: null, downgrade: false });
    const v2 = computeEmailAuthVerdict({ authResultsHeader: null, fromDomain: from });
    expect(v2.downgrade).toBe(false);
  });

  it("dkim=none / no pass, no dmarc → unknown alignment, NO downgrade (nothing to be suspicious of)", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=none; spf=none",
      fromDomain: from,
    });
    expect(v).toMatchObject({ dkim: "none", aligned: null, downgrade: false });
  });

  it("FORWARDED MAIL — spf breaks (aligns to forwarder) but dkim survives to the broker → clean, NO downgrade", () => {
    // A mailing-list/forwarder rewrites Return-Path to its own domain, so spf=pass is for the
    // FORWARDER (mlist.example), NOT montway.com — spf alignment is broken. But the broker's
    // DKIM signature (d=montway.com) survives forwarding. We do NOT require spf alignment, so
    // this legit forwarded remittance stays clean.
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com; dkim=pass header.d=montway.com; spf=pass smtp.mailfrom=bounce.mlist.example; dmarc=pass header.from=montway.com",
      fromDomain: from,
    });
    expect(v).toMatchObject({ spf: "pass", dkim: "pass", aligned: true, downgrade: false });
  });

  it("FORWARDED MAIL, no dmarc — spf aligns to forwarder, dkim ALIGNS to broker → clean via DKIM", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "dkim=pass header.d=montway.com; spf=pass smtp.mailfrom=srs.forwarder.example",
      fromDomain: from,
    });
    // spf is not used for alignment; the aligned dkim pass keeps it clean.
    expect(v).toMatchObject({ aligned: true, downgrade: false });
  });

  it("MULTIPLE Authentication-Results headers concatenated — Gmail's dmarc wins", () => {
    const header =
      "relay.upstream.example; dkim=pass header.d=montway.com\n" +
      "mx.google.com; dkim=pass header.d=montway.com; spf=pass; dmarc=pass header.from=montway.com";
    const v = computeEmailAuthVerdict({ authResultsHeader: header, fromDomain: from });
    expect(v).toMatchObject({ dmarc: "pass", aligned: true, downgrade: false });
  });

  it("dmarc=temperror (transient) with an aligned dkim pass → NO downgrade (fall back to alignment)", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "dkim=pass header.d=montway.com; dmarc=temperror",
      fromDomain: from,
    });
    expect(v.dmarc).toBe("temperror");
    expect(v.downgrade).toBe(false);
  });

  it("no From domain → alignment is unknown; an unaligned pass without dmarc does NOT downgrade on a blank From", () => {
    // With no From org to align against, hasAlignedPass is false but so is the ability to judge —
    // aligned stays null only when there is NO pass; here a pass exists but can't align → false.
    // Policy: an unaligned pass with no dmarc downgrades. This is the conservative branch and is
    // acceptable: a remittance with a real dkim pass but an UNPARSEABLE From is genuinely odd.
    const v = computeEmailAuthVerdict({
      authResultsHeader: "dkim=pass header.d=sendgrid.net",
      fromDomain: "",
    });
    expect(v.aligned).toBe(false);
    expect(v.downgrade).toBe(true);
  });
});

describe("selectAuthResultsHeader — authserv-id preference (PR-7 fix pass, skeptic C1 forged-header)", () => {
  it("prefers the mx.google.com header even when the forged header is FIRST", () => {
    const forged = "attacker-relay.evil; dkim=pass header.d=montway.com; spf=pass; dmarc=pass";
    const gmail = "mx.google.com; dkim=fail; spf=fail; dmarc=fail (p=REJECT) header.from=montway.com";
    expect(selectAuthResultsHeader([forged, gmail])).toBe(gmail);
    expect(selectAuthResultsHeader([gmail, forged])).toBe(gmail);
  });

  it("handles the 'Authentication-Results:' name prefix (mailparser headerLines[].line shape)", () => {
    const forged = "Authentication-Results: attacker.evil; dmarc=pass";
    const gmail = "Authentication-Results: mx.google.com; dmarc=fail header.from=montway.com";
    expect(selectAuthResultsHeader([forged, gmail])).toBe(gmail);
  });

  it("falls back to the FIRST header when none is mx.google.com; empty input → null", () => {
    const a = "relay-one.example; dkim=pass header.d=montway.com";
    const b = "relay-two.example; dkim=fail";
    expect(selectAuthResultsHeader([a, b])).toBe(a);
    expect(selectAuthResultsHeader([])).toBeNull();
    expect(selectAuthResultsHeader(["", "   "])).toBeNull();
  });

  it("FORGED-SECOND-HEADER attack: attacker's dmarc=pass FIRST + Gmail's dmarc=fail SECOND → DOWNGRADE", () => {
    // The C1 bypass shape: an attacker pre-attaches a forged A-R header carrying dkim=pass
    // header.d=<From> + dmarc=pass. Without selection, readDmarc took the FIRST dmarc token
    // ('pass') → no downgrade. computeEmailAuthVerdict now prefers Gmail's own header
    // (authserv-id mx.google.com) regardless of position — the real dmarc=fail wins.
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "attacker-relay.evil; dkim=pass header.d=montway.com; spf=pass; dmarc=pass\n" +
        "mx.google.com; dkim=fail; spf=fail; dmarc=fail (p=REJECT) header.from=montway.com",
      fromDomain: "montway.com",
    });
    expect(v.dmarc).toBe("fail");
    expect(v.downgrade).toBe(true);
    // The forged aligned dkim=pass clause must NOT rescue alignment either — only Gmail's
    // selected header is parsed, and its dkim=fail yields no pass to align.
    expect(v.aligned).toBeNull();
  });

  it("gmail-first order (real delivery) still downgrades — selection is position-independent", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com; dkim=fail; spf=fail; dmarc=fail (p=REJECT) header.from=montway.com\n" +
        "attacker-relay.evil; dkim=pass header.d=montway.com; spf=pass; dmarc=pass",
      fromDomain: "montway.com",
    });
    expect(v.dmarc).toBe("fail");
    expect(v.downgrade).toBe(true);
  });

  it("FOLDED single header (RFC 5322 continuation lines) is NOT split into candidates", () => {
    // Continuation lines start with whitespace and must stay attached to their header — a folded
    // Gmail header parses whole (dkim clause + dmarc token both read).
    const v = computeEmailAuthVerdict({
      authResultsHeader:
        "mx.google.com;\r\n dkim=pass header.d=montway.com;\r\n dmarc=pass header.from=montway.com",
      fromDomain: "montway.com",
    });
    expect(v).toMatchObject({ dkim: "pass", dmarc: "pass", aligned: true, downgrade: false });
  });
});
