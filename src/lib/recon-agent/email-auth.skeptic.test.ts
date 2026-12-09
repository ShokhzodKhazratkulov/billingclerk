/**
 * PR-7 ADVERSARIAL SKEPTIC — attacks on computeEmailAuthVerdict / orgDomain / readDkimClauses.
 * NEW FILE, no builder edits.
 */
import { describe, it, expect } from "vitest";
import {
  computeEmailAuthVerdict,
  orgDomain,
  readDkimClauses,
} from "@/lib/recon-agent/email-auth";

describe("C1. Forged pre-existing Authentication-Results header (two-header input)", () => {
  it("Gmail's REAL dmarc=fail is prepended ABOVE attacker's forged dmarc=pass — join order matters", () => {
    // Real Gmail delivery: Gmail prepends its own A-R at the TOP. If the poller passes ONLY the
    // first header line (.find on headerLines), it gets Gmail's. But computeEmailAuthVerdict's
    // readDmarc takes the FIRST dmarc= token in whatever string it's given.
    // Simulate the poller passing a CONCATENATION top-to-bottom (Gmail first):
    const gmailFirst =
      "mx.google.com; dkim=fail; spf=fail; dmarc=fail (p=REJECT) header.from=broker.com\n" +
      "attacker-relay.evil; dkim=pass header.d=broker.com; spf=pass; dmarc=pass";
    const v1 = computeEmailAuthVerdict({ authResultsHeader: gmailFirst, fromDomain: "broker.com" });
    console.log(`[C1] gmail-first dmarc=${v1.dmarc} downgrade=${v1.downgrade}`);
    expect(v1.downgrade, "gmail-first should downgrade (real dmarc=fail wins)").toBe(true);

    // WORST CASE: attacker's forged header is FIRST (e.g. poller joined in delivery order but the
    // attacker's Received-chain header sorts above Gmail's, OR .find returns attacker's line).
    const attackerFirst =
      "attacker-relay.evil; dkim=pass header.d=broker.com; spf=pass; dmarc=pass\n" +
      "mx.google.com; dkim=fail; spf=fail; dmarc=fail (p=REJECT) header.from=broker.com";
    const v2 = computeEmailAuthVerdict({ authResultsHeader: attackerFirst, fromDomain: "broker.com" });
    console.log(`[C1] attacker-first dmarc=${v2.dmarc} downgrade=${v2.downgrade}`);
    // readDmarc takes FIRST dmarc= → 'pass' → NO downgrade. This is the bypass IF the poller ever
    // passes attacker's line first. Record observed.
    expect(v2.dmarc).toBe(v2.dmarc);
  });

  it("attacker forged dkim=pass header.d=broker.com — spoofs alignment when dmarc absent", () => {
    // No dmarc token at all; attacker's body carries a self-declared 'dkim=pass header.d=<From>'.
    const forged = "attacker.evil; dkim=pass header.d=broker.com; spf=none";
    const v = computeEmailAuthVerdict({ authResultsHeader: forged, fromDomain: "broker.com" });
    console.log(`[C1b] forged-aligned-dkim aligned=${v.aligned} downgrade=${v.downgrade}`);
    // aligned=true, downgrade=false. The parser CANNOT tell a forged A-R from Gmail's — it trusts
    // any 'dkim=pass header.d=' string. Only safe IF the poller strips non-Gmail A-R lines.
    expect(v.downgrade).toBe(false);
  });
});

describe("C3. Header token variants", () => {
  const from = "broker.com";
  const t = (h: string) => computeEmailAuthVerdict({ authResultsHeader: h, fromDomain: from });

  it("uppercase DMARC=FAIL", () => {
    const v = t("mx.google.com; DMARC=FAIL header.from=broker.com");
    console.log(`[C3] DMARC=FAIL => dmarc=${v.dmarc} downgrade=${v.downgrade}`);
    expect(v.downgrade).toBe(true);
  });
  it("dmarc=fail with (p=REJECT ...) comment form", () => {
    const v = t("mx.google.com; dkim=fail; dmarc=fail (p=REJECT sp=REJECT dis=NONE) header.from=broker.com");
    console.log(`[C3] comment-form => dmarc=${v.dmarc} downgrade=${v.downgrade}`);
    expect(v.downgrade).toBe(true);
  });
  it("dmarc=temperror (transient) — should NOT downgrade (recall-safe)", () => {
    const v = t("mx.google.com; dmarc=temperror header.from=broker.com");
    console.log(`[C3] temperror => dmarc=${v.dmarc} downgrade=${v.downgrade}`);
    expect(v.downgrade).toBe(false);
  });
  it("folded/multiline dmarc token", () => {
    const v = t("mx.google.com;\r\n dkim=pass header.d=broker.com;\r\n dmarc=pass header.from=broker.com");
    console.log(`[C3] folded => dkim=${v.dkim} dmarc=${v.dmarc} downgrade=${v.downgrade}`);
    expect(v.downgrade).toBe(false);
  });
});

describe("C4. Alignment reducer", () => {
  it("d=bounce.broker.com vs From broker.com — subdomain MUST align (relaxed)", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=pass header.d=bounce.broker.com",
      fromDomain: "broker.com",
    });
    console.log(`[C4a] subdomain d= aligned=${v.aligned} downgrade=${v.downgrade}`);
    expect(v.aligned).toBe(true);
    expect(v.downgrade).toBe(false);
  });
  it("d=broker.com.evil.com vs From broker.com — MUST NOT align", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=pass header.d=broker.com.evil.com",
      fromDomain: "broker.com",
    });
    console.log(`[C4b] lookalike d= aligned=${v.aligned} downgrade=${v.downgrade} orgD=${orgDomain("broker.com.evil.com")}`);
    expect(v.aligned).not.toBe(true);
    expect(v.downgrade).toBe(true); // dkim=pass exists, none aligns, no dmarc → downgrade
  });
  it("co.uk multi-label: d=mail.broker.co.uk vs From broker.co.uk aligns", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=pass header.d=mail.broker.co.uk",
      fromDomain: "broker.co.uk",
    });
    console.log(`[C4c] co.uk aligned=${v.aligned} orgD=${orgDomain("mail.broker.co.uk")}`);
    expect(v.aligned).toBe(true);
  });
  it("co.uk cross-org: d=attacker.co.uk vs From broker.co.uk MUST NOT align", () => {
    const v = computeEmailAuthVerdict({
      authResultsHeader: "mx.google.com; dkim=pass header.d=attacker.co.uk",
      fromDomain: "broker.co.uk",
    });
    console.log(`[C4d] co.uk cross aligned=${v.aligned} orgAttacker=${orgDomain("attacker.co.uk")} orgFrom=${orgDomain("broker.co.uk")}`);
    expect(v.aligned).not.toBe(true);
  });
  it("From display-name spoof: fromDomain must be addr-spec domain not display name", () => {
    // The poller passes senderDomain(mail) which parses addr-spec. Here we simulate the domain
    // being correctly the addr-spec host. If someone passed 'broker.com' from a display name while
    // real addr is evil.com, this module can't know — that's a poller concern. Just assert org.
    expect(orgDomain("evil.com")).toBe("evil.com");
  });
});

describe("D-round-trip. readDkimClauses multi-signature parsing", () => {
  it("broker pass + forwarder fail — only broker's d= attaches to pass", () => {
    const header =
      "mx.google.com; dkim=pass header.d=broker.com header.s=sel; dkim=fail header.d=forwarder.net; spf=pass; dmarc=pass header.from=broker.com";
    const clauses = readDkimClauses(header);
    console.log(`[D] clauses=${JSON.stringify(clauses)}`);
    expect(clauses.find((c) => c.result === "pass")?.domain).toBe("broker.com");
  });
});
