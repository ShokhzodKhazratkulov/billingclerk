import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import nextConfig from "../../../next.config";

/**
 * THE DELETE, ASSERTED (R11).
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY A TEST ABOUT ABSENT FILES IS NOT BUSYWORK
 * ────────────────────────────────────────────────────────────────────────────
 * "We deleted the old inbox" is the release's headline claim, and it is the one
 * claim nothing else in the suite can fail on: a resurrected route file, a
 * re-added `?legacy=1` branch, or a re-imported projection module would all
 * compile, pass tsc, and pass every behavioural test — while quietly restoring
 * the second queue the flip exists to remove. Owner ruling D10 says the
 * redirect "renders the new surface, so it cannot become a hiding place"; this
 * file is what makes that enforceable rather than aspirational.
 *
 * It asserts three things a future commit could otherwise undo silently:
 *
 *  1. THE SURFACES ARE GONE — the page tree, the card components, the projection
 *     package, and every decide/list route that fed them.
 *  2. THE REDIRECT IS PERMANENT AND COVERS THE SUBTREE. `permanent: true` is a
 *     308, not a 307: a 307 tells every browser and bookmark to keep asking.
 *  3. NOTHING IMPORTS THE DEAD PACKAGE. A single surviving import of
 *     `needs-attention/*` would mean a module resurrected the projection layer
 *     under a different name.
 */

const ROOT = resolve(__dirname, "../../..");

/** Everything R11 deletes. Each entry names WHY, because a list of paths with no
 *  reasons is a list a future reader will assume is stale. */
const MUST_NOT_EXIST: ReadonlyArray<readonly [string, string]> = [
  ["src/app/agents", "the legacy Agent Inbox page tree, including legacy-inbox.tsx and both fail-safe legacy renders"],
  ["src/components/needs-attention", "the queue/card/detail component family the legacy page rendered"],
  ["src/lib/needs-attention", "the projection layer, its registry, its handlers and its command store"],
  ["src/app/api/agent-actions", "the legacy list + decide + bulk-dismiss routes"],
  ["src/app/api/needs-attention", "the projection's own read/decide/count/health routes"],
  ["src/app/api/recon-agent/[id]", "the per-agent recon decide route"],
  ["src/app/api/verify-agent/[id]", "the per-agent verify decide route"],
  ["src/app/api/recon-agent/accuracy", "the accuracy report route, whose only reader was the deleted /agents tab"],
  ["src/app/api/recon-agent/actions", "the AgentAction-keyed 'open original' route (moved to /api/recon-agent/items)"],
  ["src/app/api/cron/attention-reconcile", "the standalone reconciler cron — the tick's hook owns it now"],
  ["src/lib/ar-agent/execute.ts", "the legacy AR decide/execute engine"],
  ["src/lib/ar-agent/decide.ts", "the legacy AR decide entry point"],
  ["src/lib/ar-agent/finalize.ts", "the legacy AR finalize (TX B) — ported into executor-remote + ar-dunning"],
  ["src/lib/ar-agent/send-dispatch.ts", "the legacy AR send sandwich — ported into executor-remote"],
  ["src/lib/ar-agent/auto-execute.ts", "the auto-send stage (owner ruling D7 forbids the shape it would become)"],
  ["src/lib/ar-agent/proposal-hygiene.ts", "the AgentAction-grain dedupe/expiry the partial unique replaces"],
  ["src/lib/recon-agent/decide.ts", "the legacy recon decide engine"],
  ["src/lib/verify-agent/decide.ts", "the legacy verify decide engine"],
  ["src/lib/hooks/use-agent-actions.ts", "the legacy card list/decide client hooks"],
  ["src/lib/hooks/use-needs-attention.ts", "the projection's client hooks"],
  ["src/lib/telegram/agent-callbacks.ts", "the Telegram approve/dismiss callbacks (see agent-digest.ts)"],
];

/** The REUSE-OR-DIE survivors: modules whose engines were reused rather than
 *  re-implemented. Their absence would mean somebody forked the logic instead. */
const MUST_EXIST: ReadonlyArray<readonly [string, string]> = [
  ["src/lib/inbox/fingerprint.ts", "executor-claim's canonicalizer — moved, never re-implemented (C-17)"],
  ["src/lib/inbox/result-payload.ts", "the resultJson validator action-result.ts recorded a removal obligation for"],
  ["src/lib/inbox/agent-run.ts", "the AgentRun writer — the table D9 deliberately does NOT rename"],
  ["src/lib/inbox/agent-roster.ts", "the specialist roster + liveness floor the pipeline watcher reads"],
  ["src/lib/verify-agent/live-finding.ts", "the live re-derive verify.accept_parsed_value depends on"],
  ["src/lib/ar-agent/follow-up-pause.ts", "the pause engine ar.mark_disputed depends on"],
  ["src/lib/ar-agent/send-payload.ts", "hashArDunningPayload + classifyArSendFailure, used by the R7 handlers"],
];

describe("R11 — the legacy inbox is DELETED, not hidden", () => {
  it.each(MUST_NOT_EXIST)("removes %s (%s)", (path, why) => {
    expect(
      existsSync(resolve(ROOT, path)),
      `${path} is back. It was deleted because ${why}. A resurrected legacy ` +
        `surface compiles and passes every other test while restoring the second ` +
        `queue this release exists to remove.`
    ).toBe(false);
  });

  it.each(MUST_EXIST)("keeps %s (%s)", (path, why) => {
    expect(
      existsSync(resolve(ROOT, path)),
      `${path} is missing. It exists because ${why} — if it was deleted, the ` +
        `logic was almost certainly re-implemented somewhere else, which is C-17.`
    ).toBe(true);
  });

  it("leaves NO import of the deleted needs-attention package anywhere in src/", () => {
    // A grep, deliberately: tsc would catch a broken import, but NOT a module
    // that re-created the package under the same path. This asserts the absence
    // of the dependency, which is the property that matters.
    const offenders = grepSrc(/from\s+["'](@\/lib\/needs-attention|.*\/needs-attention)\//);
    expect(
      offenders,
      `these modules still import the deleted projection package:\n${offenders.join("\n")}`
    ).toEqual([]);
  });

  it("leaves NO Prisma access to the three renamed legacy tables", () => {
    // The tables are RENAMED and write-REVOKED, so a surviving
    // `tx.agentAction.*` would be a runtime failure the type system cannot see
    // once someone adds an `as any`. This catches it in source.
    const offenders = grepSrc(/\.(agentAction|needsAttentionItem|attentionCommand)\s*\./);
    expect(
      offenders,
      `these modules still read/write a table that was renamed to *Archive and ` +
        `had its writes REVOKED:\n${offenders.join("\n")}`
    ).toEqual([]);
  });
});

describe("R11 — /agents is a bookmark catch, not an escape hatch (owner ruling D10)", () => {
  it("declares a PERMANENT redirect for /agents and its whole subtree", async () => {
    const redirects = await nextConfig.redirects!();
    const bySource = new Map(redirects.map((r) => [r.source, r]));

    const exact = bySource.get("/agents");
    expect(exact, "no redirect declared for /agents — the old URL would 404").toBeDefined();
    expect(exact!.destination).toBe("/decisions");
    // 308, not 307. A temporary redirect tells every browser and bookmark to
    // keep asking, which is how a decommissioned URL stays alive for years.
    expect(exact!.permanent, "/agents must be a PERMANENT (308) redirect").toBe(true);

    const subtree = bySource.get("/agents/:path*");
    expect(subtree, "no redirect for the /agents subtree — a deep bookmark would 404").toBeDefined();
    expect(subtree!.destination).toBe("/decisions");
    expect(subtree!.permanent).toBe(true);
  });

  it("has no `legacy` branch left anywhere in the inbox surface", () => {
    // The `?legacy=1` branch and both fail-safe `<LegacyAgentInbox/>` returns are
    // deleted by ruling. "Silently falling back to a decommissioned surface is
    // how a cutover pretends to have happened."
    const offenders = grepSrc(/legacy\s*===?\s*["']1["']|LegacyAgentInbox/);
    expect(offenders, `a legacy escape hatch survives in:\n${offenders.join("\n")}`).toEqual([]);
  });
});

describe("Decisions rename (2026-09-10 owner ruling) — /inbox is free for messages", () => {
  it("declares a PERMANENT redirect for the /inbox/evidence bookmark, to /decisions/evidence", async () => {
    const redirects = await nextConfig.redirects!();
    const bySource = new Map(redirects.map((r) => [r.source, r]));

    const evidence = bySource.get("/inbox/evidence");
    expect(evidence, "no redirect declared for /inbox/evidence — a bookmarked link would 404").toBeDefined();
    expect(evidence!.destination).toBe("/decisions/evidence");
    expect(evidence!.permanent, "/inbox/evidence must be a PERMANENT (308) redirect").toBe(true);
  });

  it("declares NO redirect with source exactly /inbox — a sibling slice owns that path for driver messages", async () => {
    const redirects = await nextConfig.redirects!();
    const bareInbox = redirects.find((r) => r.source === "/inbox");
    expect(
      bareInbox,
      "a redirect for bare /inbox exists — it would make the driver-message surface a sibling slice " +
        "builds there unreachable at its own URL. Only /inbox/evidence (a bookmark catch) may redirect."
    ).toBeUndefined();
  });
});

/** Walk `src/`, returning every file whose text matches. Test files are included
 *  on purpose: a test that still imports the dead package is the same evidence. */
function grepSrc(pattern: RegExp): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      // This file NAMES the forbidden shapes in order to forbid them; excluding
      // it is not an exemption, it is the difference between a guard and a
      // guard that matches its own explaining text.
      if (full.endsWith("legacy-removal.test.ts")) continue;
      const text = readFileSync(full, "utf8");
      // Strip line and block comments before matching: a guard that can be
      // satisfied — or tripped — by prose protects nothing either way.
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (pattern.test(code)) out.push(full.slice(ROOT.length + 1));
    }
  };
  walk(resolve(ROOT, "src"));
  return out.sort();
}
