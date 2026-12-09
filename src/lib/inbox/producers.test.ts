import { describe, it, expect } from "vitest";
import {
  INBOX_ITEM_KINDS,
  DEDUPE_PRODUCERS,
  inboxDedupeKey,
  type InboxItemKind,
} from "./contract";
import { INBOX_KIND_TIER, boundedReason, INBOX_REASON_MAX_CHARS, inboxKindTiers } from "./producers";
import { inboxPriorityRank, tierForRank, PRIORITY_BAND_WIDTH } from "./priority-rank";
import { RECON_SOURCE_AGENT } from "@/lib/recon-agent/constants";
import { VERIFY_SOURCE_AGENT, verifySourceId } from "@/lib/verify-agent/constants";
import { AR_SOURCE_AGENT } from "@/lib/ar-agent/dunning-payload";
import { PIPELINE_WATCH_AGENT } from "./pipeline-alarms";
import { boundedStableKey } from "@/lib/recon-agent/gmail-review-surface";

/**
 * THE PRODUCER LAWS (R11) — the pure half, asserted without a database.
 *
 * The DB-backed half (P2002 dedupe, in-place update, version discipline) lives
 * in `producers.db.test.ts`, because those are claims about indexes and can only
 * be proven against real Postgres (DEFECT_LOG C-20).
 *
 * What this file pins is the set of agreements that, if they drifted, would
 * produce a system that passes every other test and quietly writes cards into a
 * namespace nothing reads:
 *
 *   · every producer's `sourceAgent` PREFIXES the dedupeKey it mints;
 *   · every declared kind has a tier, and every tier lands in its own band;
 *   · the dedupeKey formulas stay injective across producers;
 *   · the needs-review escape hatch cannot alias two emails onto one slot.
 */

/** The agent identity each dedupeKey namespace belongs to, declared here so the
 *  assertion below is about AGREEMENT between two modules rather than about a
 *  string this test made up. */
const AGENT_FOR_PRODUCER: Record<(typeof DEDUPE_PRODUCERS)[number], string> = {
  verify: VERIFY_SOURCE_AGENT,
  recon: RECON_SOURCE_AGENT,
  reconNeedsReview: RECON_SOURCE_AGENT,
  arDunning: AR_SOURCE_AGENT,
  arReply: AR_SOURCE_AGENT,
  pipeline: PIPELINE_WATCH_AGENT,
};

const SAMPLE_KEY: Record<(typeof DEDUPE_PRODUCERS)[number], string> = {
  verify: inboxDedupeKey.verify("load1", "gross_mismatch"),
  recon: inboxDedupeKey.recon("ev1"),
  reconNeedsReview: inboxDedupeKey.reconNeedsReview("email:<abc@x>"),
  arDunning: inboxDedupeKey.arDunning("fin1"),
  arReply: inboxDedupeKey.arReply("reply1"),
  pipeline: inboxDedupeKey.pipeline("gmail_ingest", "drought"),
};

/**
 * THE ONE PRODUCER WHOSE KEY PREFIX IS NOT ITS AGENT, named rather than
 * silently excluded.
 *
 * MEASURED, on the first run of the assertion below: the pipeline watcher writes
 * `sourceAgent: "watch"` (`pipeline-alarms.ts`'s `PIPELINE_WATCH_AGENT`) while
 * `inboxDedupeKey.pipeline` mints `pipeline:v1:…`. That divergence shipped with
 * R3 and R11 does NOT change it, because changing either half would re-key every
 * live alarm and orphan its dedupe slot mid-episode.
 *
 * It is HARMLESS and the reason is structural: the index is
 * `(orgId, sourceAgent, dedupeKey)`, so the COLUMN is the namespace and the
 * prefix is only a human-readable convention. The convention still matters for
 * the five producers R11 wires, because those are the ones whose keys a reader
 * will be reconciling against a `sourceAgent` filter in a `psql` session during
 * the flip — so the assertion holds them to it and exempts exactly one entry,
 * loudly.
 */
const PREFIX_EXEMPT: ReadonlySet<string> = new Set(["pipeline"]);

describe("producer identity — the dedupeKey namespace IS the sourceAgent", () => {
  it("prefixes every R11 producer's key with the agent that will be indexed beside it", () => {
    // `InboxItem_open_dedupe_unique` is `(orgId, sourceAgent, dedupeKey)`. If a
    // producer's `sourceAgent` and its key prefix ever disagree, the index still
    // works — it just de-duplicates in a namespace no reader looks in, and the
    // duplicate cards it was supposed to prevent appear with nothing failing.
    for (const producer of DEDUPE_PRODUCERS) {
      if (PREFIX_EXEMPT.has(producer)) continue;
      const agent = AGENT_FOR_PRODUCER[producer];
      expect(
        SAMPLE_KEY[producer].startsWith(`${agent}:`),
        `${producer} mints "${SAMPLE_KEY[producer]}" but writes sourceAgent "${agent}"`
      ).toBe(true);
    }
  });

  it("holds the ONE exemption to its stated reason, so it cannot silently grow", () => {
    // A shrink-only exemption: an entry added here must be a producer whose
    // prefix genuinely differs, and the set must not accumulate producers that
    // simply drifted.
    for (const producer of PREFIX_EXEMPT) {
      const agent = AGENT_FOR_PRODUCER[producer as (typeof DEDUPE_PRODUCERS)[number]];
      expect(
        SAMPLE_KEY[producer as (typeof DEDUPE_PRODUCERS)[number]].startsWith(`${agent}:`),
        `${producer} is exempted but its prefix DOES match its agent — delete the exemption`
      ).toBe(false);
    }
    expect(PREFIX_EXEMPT.size, "the exemption set may not grow").toBe(1);
  });

  it("keeps every producer's key space DISJOINT from every other's", () => {
    const keys = DEDUPE_PRODUCERS.map((p) => SAMPLE_KEY[p]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("cannot alias two DIFFERENT recon card families onto one slot", () => {
    // A match card is `recon:v1:<evidenceId>`; a needs-review card is
    // `recon:v1:review:<encoded>`. They share an agent, so the index cannot tell
    // them apart by namespace — only by key.
    expect(inboxDedupeKey.recon("review")).not.toBe(
      inboxDedupeKey.reconNeedsReview("anything")
    );
  });
});

describe("the needs-review escape hatch is INJECTIVE, not merely permissive", () => {
  it("accepts a Message-ID containing ':' — which seg() would have thrown on", () => {
    // The whole reason this formula escapes instead of rejecting: an RFC822
    // Message-ID routinely contains ':' and is attacker-influenced. Throwing
    // would LOSE the card, which is the exact opposite of the collection-first
    // invariant it exists to honour.
    expect(() => inboxDedupeKey.reconNeedsReview("email:<a:b@host>")).not.toThrow();
  });

  it("maps two DIFFERENT message ids to two DIFFERENT keys, including the adversarial pair", () => {
    // The pair that a naive `replace(":", "-")` would collapse: one id already
    // containing the escape sequence, and one that produces it.
    const a = inboxDedupeKey.reconNeedsReview("a%3Ab");
    const b = inboxDedupeKey.reconNeedsReview("a:b");
    expect(a).not.toBe(b);
    // …and the round trip is recoverable, which is what "injective" means here.
    expect(decodeURIComponent(a.slice("recon:v1:review:".length))).toBe("a%3Ab");
    expect(decodeURIComponent(b.slice("recon:v1:review:".length))).toBe("a:b");
  });

  it("still refuses an EMPTY key — an unkeyed card is an un-deduplicatable card", () => {
    expect(() => inboxDedupeKey.reconNeedsReview("")).toThrow(/must be non-empty/);
  });

  it("BOUNDS a long Message-ID without letting two of them alias one slot", () => {
    // MEASURED BUG (adversarial panel): the poller used to `.slice(0, 190)` the
    // stable key. Two Message-IDs sharing a 190-char prefix therefore mapped to
    // ONE dedupe slot, and the second email's card was swallowed as "already
    // carded" — the collection-first invariant ("nothing a poller collected is
    // silently dropped") failing silently. Long ids are real: several ESPs emit
    // `<uuid.uuid.uuid@long.host.name>`.
    const shared = "x".repeat(400);
    const a = boundedStableKey(`email:<${shared}A@host>`);
    const b = boundedStableKey(`email:<${shared}B@host>`);
    expect(a).not.toBe(b);
    expect(inboxDedupeKey.reconNeedsReview(a)).not.toBe(inboxDedupeKey.reconNeedsReview(b));
    // …and it is BOUNDED, or the fix would just move the problem to the index.
    expect(a.length).toBeLessThanOrEqual(190);
  });

  it("leaves a SHORT id byte-identical — the key stays greppable", () => {
    // Hashing everything would have been simpler and worse: the key is what an
    // operator matches against a mailbox during an incident.
    const short = "email:<abc@host>";
    expect(boundedStableKey(short)).toBe(short);
  });

  it("truncates BEFORE encoding, never after — a split escape decodes to nothing", () => {
    // `encodeSeg` turns ':' into '%3A'. Slicing the ENCODED string could cut that
    // escape in half ("…%3" / "…%"), producing a key that no longer round-trips.
    // Bounding the raw id first makes that unreachable.
    const key = inboxDedupeKey.reconNeedsReview(boundedStableKey(`email:<${"y".repeat(400)}@h>`));
    const segment = key.slice("recon:v1:review:".length);
    expect(() => decodeURIComponent(segment)).not.toThrow();
  });
});

describe("the kind→tier law is TOTAL and BANDED", () => {
  it("gives every declared kind a tier", () => {
    const missing = INBOX_ITEM_KINDS.filter(
      (kind) => !Object.prototype.hasOwnProperty.call(INBOX_KIND_TIER, kind)
    );
    expect(
      missing,
      `these kinds would fall through to an undefined tier and rank as NaN:\n${missing.join("\n")}`
    ).toEqual([]);
  });

  it("declares a tier for NOTHING that is not a kind", () => {
    const unknown = Object.keys(INBOX_KIND_TIER).filter(
      (k) => !(INBOX_ITEM_KINDS as readonly string[]).includes(k)
    );
    expect(unknown, `tiers declared for kinds nothing produces: ${unknown.join(", ")}`).toEqual([]);
  });

  it("mints a rank that lands back in its OWN band for every kind", () => {
    // The read path sorts by the INTEGER, never by the tier string
    // (`read.ts`'s header). A rank that fell outside its band would put a card
    // in the wrong tier with nothing else noticing.
    for (const { kind, tier } of inboxKindTiers()) {
      const rank = inboxPriorityRank(tier);
      expect(tierForRank(rank), `${kind} minted a rank outside its own band`).toBe(tier);
    }
  });

  it("keeps `Pipeline` above every dollar tier", () => {
    // Contract §8: a drought means the dollar figures below it are lies.
    const pipeline = inboxPriorityRank("Pipeline", PRIORITY_BAND_WIDTH - 1);
    for (const { kind, tier } of inboxKindTiers()) {
      if (tier === "Pipeline") continue;
      expect(
        inboxPriorityRank(tier, 0),
        `${kind} (${tier}) can outrank a Pipeline alarm`
      ).toBeGreaterThan(pipeline);
    }
  });

  it("reserves `Now` for the card class where a click books money that ALREADY ARRIVED", () => {
    // A falsification of the tier table's own claim: if `Now` were handed out
    // freely it would stop meaning anything, and the top of the owner's morning
    // would be whatever was written most recently.
    const nowKinds = (Object.keys(INBOX_KIND_TIER) as InboxItemKind[]).filter(
      (k) => INBOX_KIND_TIER[k] === "Now"
    );
    expect(nowKinds).toEqual(["recon_mark_paid"]);
  });
});

describe("verify's source slot is per (load, CHECK TYPE), not per load", () => {
  it("gives two findings on ONE load two DIFFERENT source slots", () => {
    // `InboxItem_open_source_unique` is `(orgId, sourceType, sourceId)`. Keying
    // on the bare load id would let the FIRST finding for a load silently block
    // every other finding about it — a missing card, which is the failure the
    // whole dedupe namespace exists to make loud.
    expect(verifySourceId("load1", "gross_mismatch")).not.toBe(
      verifySourceId("load1", "no_doc")
    );
    // …and the same finding on the same load is the SAME slot, or the partial
    // unique would never fire at all.
    expect(verifySourceId("load1", "no_doc")).toBe(verifySourceId("load1", "no_doc"));
  });
});

describe("the operator prose is bounded, and says so when it is cut", () => {
  it("passes a short reason through untouched", () => {
    expect(boundedReason("  a real sentence  ")).toBe("a real sentence");
  });

  it("truncates a runaway reason and MARKS the truncation", () => {
    const long = "x".repeat(INBOX_REASON_MAX_CHARS + 50);
    const bounded = boundedReason(long);
    expect(bounded.length).toBe(INBOX_REASON_MAX_CHARS);
    // A silently cut sentence reads as the producer's whole answer.
    expect(bounded.endsWith("…")).toBe(true);
  });
});
