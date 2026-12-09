import { describe, it, expect } from "vitest";
import { normalizePayerName as npn, PAYER_FAMILIES } from "./normalize";
import {
  applyPayerAliases,
  payerTokens,
  planPayerFamilySeed,
  suggestPayerCustomer,
} from "./payer-alias-resolve";

/**
 * The pure half of recall fix F3 — payer aliases as data.
 *
 * The first two blocks are the FORMER `expandPayerFamilies` suite, carried over verbatim in
 * intent: those cases were the hard-won facts (Cox family, the ACV rename that caused
 * D-2026-0711-1, the ACERTUS/MetroGistics rebrand, the Beacon typo, the deliberate absence of
 * a Montway family). They now run through the SEED (planPayerFamilySeed) composed with the
 * RUNTIME (applyPayerAliases), which is the exact path production takes: the script writes
 * the plan's rows to CustomerPayerAlias, the matcher overlays those rows. Composing them here
 * pins that seed+runtime together still answer what the deleted code-side expansion answered.
 */
function seedThenResolve(map: Map<string, string>): Map<string, string> {
  const plan = planPayerFamilySeed(map);
  return applyPayerAliases(
    map,
    plan.rows.map((row) => ({ ...row, source: "seed" as const }))
  );
}

function seedRows(rows: { normalizedKey: string; customerId: string }[]) {
  return rows.map((row) => ({ ...row, source: "seed" as const }));
}

describe("planPayerFamilySeed + applyPayerAliases — explicit corporate-family aliasing", () => {
  it("resolves every family member to the ONE family customer the org has", () => {
    // Org's customer row is "Ready Logistics, LLC" — a Cox remittance must reach it.
    const map = seedThenResolve(new Map([[npn("Ready Logistics, LLC"), "cust_ready"]]));
    expect(map.get(npn("Cox Automotive"))).toBe("cust_ready");
    expect(map.get(npn("Cox Auto Inc"))).toBe("cust_ready");
    expect(map.get(npn("Manheim"))).toBe("cust_ready");
  });

  it("refuses to alias when TWO family members are distinct customers (human decides)", () => {
    const base = new Map([
      [npn("Ready Logistics"), "cust_ready"],
      [npn("Manheim"), "cust_manheim"],
    ]);
    const plan = planPayerFamilySeed(base);
    const map = applyPayerAliases(base, seedRows(plan.rows));
    // Direct entries intact, no alias minted for the unresolved parent.
    expect(map.get(npn("Ready Logistics"))).toBe("cust_ready");
    expect(map.get(npn("Manheim"))).toBe("cust_manheim");
    expect(map.get(npn("Cox Automotive"))).toBeUndefined();
    // …and the seed REPORTS the refusal rather than silently dropping it.
    const cox = plan.skipped.find((s) => s.family.includes("COXAUTOMOTIVE"));
    expect(cox?.reason).toBe("ambiguous");
    expect(cox?.customerIds.sort()).toEqual(["cust_manheim", "cust_ready"]);
  });

  it("never overwrites a DIRECT customer-name entry with a family alias", () => {
    const map = seedThenResolve(
      new Map([
        [npn("Cox Automotive"), "cust_cox_direct"],
        [npn("Ready Logistics"), "cust_cox_direct"], // same customer, two spellings
      ])
    );
    expect(map.get(npn("Cox Automotive"))).toBe("cust_cox_direct");
    expect(map.get(npn("Manheim"))).toBe("cust_cox_direct");
  });

  it("does nothing for orgs with no family customer, and leaves strangers alone", () => {
    const base = new Map([[npn("Montway"), "cust_montway"]]);
    const plan = planPayerFamilySeed(base);
    expect(plan.rows).toEqual([]);
    expect(plan.skipped.every((s) => s.reason === "no-customer")).toBe(true);
    const map = applyPayerAliases(base, seedRows(plan.rows));
    expect(map.size).toBe(1);
    expect(map.get(npn("Cox Automotive"))).toBeUndefined();
  });
});

describe("planPayerFamilySeed — the aliases the audits actually cost us", () => {
  it("resolves the remittance's 'ACV Auctions, Inc.' to the customer named 'ACV'", () => {
    const map = seedThenResolve(new Map([[npn("ACV"), "cust_acv"]]));
    expect(map.get(npn("ACV Auctions, Inc."))).toBe("cust_acv");
    expect(map.get(npn("ACV Transport"))).toBe("cust_acv");
  });

  it("resolves 'ACV Auctions, Inc.' when the customer holds its OFFICIAL name 'ACV Transportation LLC' (dedupe rename, 2026-07-11)", () => {
    // D-2026-0711-1: the customer-dedupe merge renamed "ACV" → "ACV Transportation LLC", and
    // the code-side family could no longer reach the customer. Held here as the historical
    // case; the STRUCTURAL fix is that an alias row is pinned to customerId, so a future
    // rename cannot repeat it at all (see the rename-survival test below).
    const map = seedThenResolve(new Map([[npn("ACV Transportation LLC"), "cust_acv"]]));
    expect(map.get(npn("ACV Auctions, Inc."))).toBe("cust_acv");
  });

  it("MetroGistics (ACERTUS's pre-rebrand name) resolves to the org's ACERTUS customer", () => {
    const map = seedThenResolve(new Map([[npn("Acertus"), "cust_acertus"]]));
    expect(map.get(npn("MetroGistics"))).toBe("cust_acertus");
    expect(map.get(npn("Metrogistics, LLC"))).toBe("cust_acertus");
  });

  it("resolves 'Acertus' when the org customer is stored as 'MetroGistics'", () => {
    const map = seedThenResolve(new Map([[npn("MetroGistics"), "cust_metro"]]));
    expect(map.get(npn("Acertus"))).toBe("cust_metro");
  });

  it("Beacon Shipping Logistics template typo 'Logitics' aliases to 'Logistics'", () => {
    const map = seedThenResolve(new Map([[npn("Beacon Shipping Logistics"), "cust_beacon"]]));
    expect(map.get(npn("Beacon Shipping Logitics"))).toBe("cust_beacon");
  });

  it("GUARD: a family with TWO distinct org customers stays UNEXPANDED (Acertus + MetroGistics both real)", () => {
    const map = seedThenResolve(
      new Map([
        [npn("Acertus"), "cust_a"],
        [npn("MetroGistics"), "cust_b"],
      ])
    );
    expect(map.get(npn("Acertus"))).toBe("cust_a"); // unchanged (direct entry wins, no cross-alias)
    expect(map.get(npn("MetroGistics"))).toBe("cust_b");
  });

  it("CAROMOTO LLC (remittance spelling) resolves to the org's Carmoto customer (owner-confirmed)", () => {
    const map = seedThenResolve(new Map([[npn("Carmoto"), "cust_carmoto"]]));
    expect(map.get(npn("CAROMOTO LLC"))).toBe("cust_carmoto");
  });

  it("GUARD: no Montway family — Montway Auto Transport + Montway B2B must NOT cross-resolve", () => {
    const map = seedThenResolve(new Map([[npn("Montway Auto Transport"), "cust_montway_auto"]]));
    expect(map.get(npn("Montway B2B"))).toBeUndefined();
  });

  it("SEED COVERAGE: every family in PAYER_FAMILIES still resolves to rows when its org has one member customer", () => {
    // The constant is now seed INPUT only. If a family were ever written so that no member
    // can produce rows (e.g. every member is the same single key), it would silently seed
    // nothing — this pins that each family is still translatable.
    for (const family of PAYER_FAMILIES) {
      const plan = planPayerFamilySeed(new Map([[family[0], "cust_seed"]]));
      const keys = plan.rows.filter((r) => r.customerId === "cust_seed").map((r) => r.normalizedKey);
      expect(keys.sort()).toEqual(family.filter((m) => m !== family[0]).slice().sort());
    }
  });
});

describe("applyPayerAliases — the runtime overlay", () => {
  it("fills a key nothing else claims, and NEVER overwrites a real customer name", () => {
    const map = new Map([["TREXPRESS", "cust_other"]]);
    applyPayerAliases(map, [
      { normalizedKey: "TREXPRESS", customerId: "cust_alias", source: "human" },
    ]);
    expect(map.get("TREXPRESS")).toBe("cust_other");
  });

  it("SURVIVES A RENAME — the alias is pinned to customerId, not to the name it was learned from", () => {
    // D-2026-0711-1's structural fix: the customer is renamed "Auto Express TR Express" →
    // "TR Express Logistics", so its NAME key changes entirely. The alias row is untouched and
    // still resolves the payer, which is precisely what the code-side array could not do.
    const before = applyPayerAliases(new Map([[npn("Auto Express TR Express"), "cust_tr"]]), [
      { normalizedKey: npn("TR EXPRESS INC"), customerId: "cust_tr", source: "human" },
    ]);
    expect(before.get(npn("TR EXPRESS INC"))).toBe("cust_tr");
    const afterRename = applyPayerAliases(new Map([[npn("TR Express Logistics"), "cust_tr"]]), [
      { normalizedKey: npn("TR EXPRESS INC"), customerId: "cust_tr", source: "human" },
    ]);
    expect(afterRename.get(npn("TR EXPRESS INC"))).toBe("cust_tr");
  });

  it("keeps a seed alias through a target rename but suppresses it after a distinct family customer appears", () => {
    const seed = [{ normalizedKey: "COX", customerId: "cust_ready", source: "seed" as const }];
    const afterTargetRename = applyPayerAliases(
      new Map([[npn("RL Holdings"), "cust_ready"]]),
      seed
    );
    expect(afterTargetRename.get("COX")).toBe("cust_ready");

    const afterManheimAdded = applyPayerAliases(
      new Map([
        [npn("Ready Logistics"), "cust_ready"],
        [npn("Manheim"), "cust_manheim"],
      ]),
      seed
    );
    expect(afterManheimAdded.get("COX")).toBeUndefined();

    // Once a human explicitly decides this now-ambiguous family key, that teaching wins.
    const humanChoice = applyPayerAliases(
      new Map([
        [npn("Ready Logistics"), "cust_ready"],
        [npn("Manheim"), "cust_manheim"],
      ]),
      [{ normalizedKey: "COX", customerId: "cust_manheim", source: "human" }]
    );
    expect(humanChoice.get("COX")).toBe("cust_manheim");
  });

  it("ignores blank/garbage rows rather than poisoning the map", () => {
    const map = applyPayerAliases(new Map(), [
      { normalizedKey: "", customerId: "cust_a", source: "human" },
      { normalizedKey: "GOOD", customerId: "", source: "human" },
    ]);
    expect(map.size).toBe(0);
  });
});

describe("payerTokens", () => {
  it("splits on punctuation, drops legal-entity words and single characters", () => {
    expect(payerTokens("TR EXPRESS, INC.").sort()).toEqual(["EXPRESS", "TR"]);
    expect(payerTokens("Preowned Auto Logistics, L.L.C.").sort()).toEqual([
      "AUTO",
      "LOGISTICS",
      "PREOWNED",
    ]);
  });

  it("is total: null/undefined/blank → []", () => {
    expect(payerTokens(null)).toEqual([]);
    expect(payerTokens(undefined)).toEqual([]);
    expect(payerTokens("  ,. ")).toEqual([]);
  });
});

describe("suggestPayerCustomer — the PROPOSE-ONLY containment resolver", () => {
  it("suggests the one customer that contains every token of the payer name (the audit's TR EXPRESS case)", () => {
    const s = suggestPayerCustomer("TR EXPRESS INC", [
      { id: "cust_tr", name: "Auto Express TR Express" },
      { id: "cust_montway", name: "Montway Auto Transport" },
    ]);
    expect(s).toEqual({
      payerKey: npn("TR EXPRESS INC"),
      customerId: "cust_tr",
      customerName: "Auto Express TR Express",
    });
  });

  it("TRAP: 'AUTO EXPRESS' matches several express-named customers → NO suggestion", () => {
    expect(
      suggestPayerCustomer("Auto Express", [
        { id: "cust_a", name: "Auto Express TR Express" },
        { id: "cust_b", name: "Auto Express Logistics" },
        { id: "cust_c", name: "Sunrise Auto Express Inc" },
      ])
    ).toBeNull();
  });

  it("TRAP: even a SINGLE all-generic containment hit is refused (no significant token)", () => {
    // Only one candidate, so the 2+-candidates guard cannot save us — the "at least one
    // non-industry-generic token" rule is what refuses this.
    expect(
      suggestPayerCustomer("Auto Express", [{ id: "cust_a", name: "Auto Express Logistics" }])
    ).toBeNull();
  });

  it("refuses a one-word payer name however unique it looks (COX reaches too much)", () => {
    expect(suggestPayerCustomer("Cox", [{ id: "cust_cox", name: "Cox Automotive Inc" }])).toBeNull();
  });

  it("refuses OVERLAP that is not containment", () => {
    // Shares TR, but the payer also names GLOBAL, which the customer does not carry.
    expect(
      suggestPayerCustomer("TR GLOBAL EXPRESS", [{ id: "cust_tr", name: "Auto Express TR" }])
    ).toBeNull();
  });

  it("works in the other direction too (customer name shorter than the payer's)", () => {
    const s = suggestPayerCustomer("Preowned Auto Logistics of New England", [
      { id: "cust_pal", name: "Preowned Auto" },
    ]);
    expect(s?.customerId).toBe("cust_pal");
  });

  it("is total: blank payer / empty book → null", () => {
    expect(suggestPayerCustomer("", [{ id: "c", name: "Anything Co" }])).toBeNull();
    expect(suggestPayerCustomer(null, [])).toBeNull();
    expect(suggestPayerCustomer("TR Express", [])).toBeNull();
  });

  it("carries the exact key the one-click accept will learn (suggestion and alias agree)", () => {
    const s = suggestPayerCustomer("Tr Express, Inc.", [
      { id: "cust_tr", name: "Auto Express TR Express" },
    ]);
    expect(s?.payerKey).toBe(npn("Tr Express, Inc."));
    // …and that key is exactly what a LATER remittance signing the same payer normalizes to,
    // so the alias learned from this suggestion matches the next payment.
    expect(npn("TR EXPRESS INC")).toBe(s?.payerKey);
  });

  it("UNDER-SUGGESTS on dotted initials rather than guessing ('T.R. Express' → no suggestion)", () => {
    // "T.R." tokenizes to two single characters, which payerTokens drops as initials/noise,
    // leaving only the generic EXPRESS — so the containment test finds nothing significant.
    // Documented deliberately: a missed suggestion costs one manual link, a wrong one teaches
    // a permanent alias. The operator can still link the payer by hand.
    expect(
      suggestPayerCustomer("T.R. Express, Inc.", [{ id: "cust_tr", name: "Auto Express TR Express" }])
    ).toBeNull();
  });
});
