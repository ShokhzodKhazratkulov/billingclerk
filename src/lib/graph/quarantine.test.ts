import "server-only";

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * THE QUARANTINE GUARD — the only automated thing standing between LangGraph and
 * DEFECT_LOG C-8.
 *
 * C-8 ("client/server or bundle boundary drift") is the class where `tsc` and
 * `vitest` stay green and only `npm run build` fails, because a `"use client"`
 * module transitively imported something that drags `db`/`pg`/`fs`/`dns` into
 * the browser bundle. `@langchain/langgraph` pulls a large Node-built-in-using
 * graph behind it, and this saver imports `withOrg → db → pg` directly. The
 * revised plan says it outright: *"`npm run build` is not optional on R9 — it is
 * the only gate that catches a LangGraph import reaching a client module."*
 *
 * A build is a slow gate that only fires once the mistake is already written.
 * These two assertions fire in the unit suite instead:
 *
 *  1. **Every file under `src/lib/graph/` opens with `import "server-only"`.**
 *     Checked by READING the file and skipping leading comments first — a guard
 *     that can be satisfied by its own explaining comment protects nothing.
 *  2. **Every file outside `src/lib/graph/` that imports it is a NAMED, SERVER-ONLY
 *     module** — scanned across the WHOLE tracked repository, not just `src/`,
 *     because `scripts/`, `tests/` and `apps/` are equally capable of reaching in.
 *
 *     ── R10 CHANGED THIS ONE, DELIBERATELY, WHICH IS WHAT IT WAS FOR ────────
 *     R9's version asserted ZERO importers and said so in its own failure
 *     message: *"Wiring it up is R10's job and must be done with the C-8
 *     client/server boundary lens applied to the importing module."* R10 wires
 *     four callers, so "zero" is no longer the law. The law it is replaced with
 *     is STRICTER than a bare allowlist, because an allowlist alone would let a
 *     listed file later acquire a `"use client"` directive:
 *
 *       (a) the importer must be in `ALLOWED_IMPORTERS` below — a human edits
 *           this list, one line per wiring decision, exactly as R9 intended; AND
 *       (b) the importer must itself open with `import "server-only"`, and must
 *           NOT carry a `"use client"` directive.
 *
 *     (b) is the part that actually stops C-8: Next's own `server-only` package
 *     fails the BUILD when a client component imports a module marked with it,
 *     so an allowed importer that is structurally server-only cannot become a
 *     browser-bundle path without failing loudly first.
 *
 * Both walk `git ls-files` — the same source of truth `scripts/check-loc.mjs`
 * uses — so build output and `node_modules` can never pollute them. The
 * Working-tree deletions are filtered by physical existence so this guard stays
 * runnable before a removal is staged; committed deletions naturally disappear
 * from `git ls-files`. The trade-off is explicit: an UNTRACKED file is not examined, which is sound only
 * because an untracked file is also not in the repo and not in the build. The
 * "has files to guard" case below exists so that a tracked-set that came back
 * empty fails loudly instead of passing vacuously.
 */

const REPO_ROOT = process.cwd();
const GRAPH_DIR = "src/lib/graph/";

/**
 * EVERY MODULE OUTSIDE THE GRAPH TREE THAT IS ALLOWED TO IMPORT IT, one line per
 * wiring decision (R10). Each is server-only and reaches the graph the way its
 * own header explains:
 *
 *   tick-runners.ts    runs `sweep@v1` around the billing-check engines
 *                      (CALL-TIME dynamic import — C-21).
 *   tick-registrations.ts
 *                      side-effect import of `graphs/drain` to register its tick
 *                      hook; `drain.ts` itself pulls no LangGraph.
 *
 *                      PRE-EXISTING RED, FIXED HERE (R11). This entry read
 *                      `tick.ts` — but the side-effect import lives in
 *                      `tick-registrations.ts`, and has since R10 split the two.
 *                      The allowlist therefore named a file that imports nothing
 *                      while the file that DOES import failed the guard, and the
 *                      suite has been red on `main` ever since. Verified by
 *                      running this test against `origin/main` with the R11 tree
 *                      stashed: same single failure, same file. Corrected rather
 *                      than carried, because a permanently-red wiring guard is a
 *                      guard everyone learns to scroll past.
 *   pipeline-alarms.ts identity-only static import of `graphs/graph-ids` (which
 *                      pulls no LangGraph), plus a call-time import of the watch
 *                      graph inside its tick hook.
 *   producers.ts       R11 — IDENTITY ONLY, exactly like pipeline-alarms.ts, and
 *                      for the same reason: every card it mints must carry the
 *                      `threadId` the saver will actually accept, and that string
 *                      has ONE builder (`decideThreadId`). The alternative was a
 *                      producer hand-rolling the thread-id format, which is how
 *                      `parseGraphThreadId` ends up refusing rows the system just
 *                      wrote. `graph-ids.ts` imports no LangGraph and no engine
 *                      (its own header explains why), so this static import does
 *                      NOT drag the graph runtime into the five agent producers —
 *                      which would be DEFECT_LOG C-21, the eager-cycle build
 *                      failure this repo has hit twice.
 *   executor-local.ts  call-time import of the decide graph AFTER the money
 *                      committed — the effect-first resume law.
 *   cron/retention/    the checkpoint reaper the saver's `deleteThread` and the
 *     route.ts         drain both refer deletion to (`graphs/retention.ts`,
 *                      which pulls no LangGraph). It carries an explicit
 *                      `import "server-only"` so the rule below stays ONE rule
 *                      rather than acquiring a route-handler exemption.
 *
 * NOT LISTED, and the stale-entry check below is what proved it: that route's
 * TEST names the same specifier inside a `vi.mock(...)`. A mock path is not an
 * import — the regex correctly does not match it — so listing it would have been
 * a permanent, unexamined pre-authorization for a file that imports nothing.
 */
const ALLOWED_IMPORTERS = [
  "src/app/api/cron/retention/route.ts",
  "src/lib/inbox/executor-local.ts",
  "src/lib/inbox/intelligence-hook.ts",
  "src/lib/inbox/pipeline-alarms.ts",
  "src/lib/inbox/producers.ts",
  "src/lib/inbox/tick-runners.ts",
  "src/lib/inbox/tick-registrations.ts",
];

function trackedFiles(pathspec: string): string[] {
  const out = execFileSync("git", ["ls-files", "--", pathspec], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return out
    .split("\n")
    .filter((line) => line.length > 0 && existsSync(resolve(REPO_ROOT, line)));
}

/**
 * The first STATEMENT of a file, with leading blank lines and leading `//` /
 * block comments stripped. Deliberately not a regex over the whole file: a file
 * whose 300th line happens to say `import "server-only"` inside a doc comment is
 * not a file that imports it.
 */
function firstStatement(source: string): string {
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (line === "") {
      i += 1;
      continue;
    }
    if (line.startsWith("//")) {
      i += 1;
      continue;
    }
    if (line.startsWith("/*")) {
      while (i < lines.length && !lines[i].includes("*/")) i += 1;
      i += 1;
      continue;
    }
    return line;
  }
  return "";
}

describe("src/lib/graph is quarantined (DEFECT_LOG C-8)", () => {
  const graphFiles = trackedFiles("src/lib/graph");

  it("has files to guard (a guard over an empty set proves nothing)", () => {
    expect(graphFiles.length).toBeGreaterThan(0);
  });

  it.each(graphFiles)("%s opens with import \"server-only\"", (file) => {
    const source = readFileSync(resolve(REPO_ROOT, file), "utf8");
    expect(firstStatement(source)).toBe('import "server-only";');
  });

  it("every importer outside src/lib/graph is named AND server-only (C-8)", () => {
    // Any module specifier that resolves into the graph tree: a "@/lib/graph…"
    // alias, or a relative path whose final segments are "lib/graph/…".
    const importsGraph = /(?:from\s+|import\s*\(?\s*|require\(\s*)["'][^"']*(?:@\/lib\/graph|(?:\.\.?\/)+(?:[\w.-]+\/)*lib\/graph)[/"']/;
    const offenders: string[] = [];
    // No pathspec: EVERY tracked file in the repo, so scripts/, tests/ and
    // apps/ are covered too — a `tsx` script importing the saver would drag the
    // same graph in, and would not be caught by a src-only scan.
    const scanned = trackedFiles(".").filter(
      (file) => !file.startsWith(GRAPH_DIR) && /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(file)
    );
    expect(scanned.length, "the repo-wide scan found no source files at all").toBeGreaterThan(100);
    const notServerOnly: string[] = [];
    for (const file of scanned) {
      const source = readFileSync(resolve(REPO_ROOT, file), "utf8");
      if (!importsGraph.test(source)) continue;
      if (!ALLOWED_IMPORTERS.includes(file)) {
        offenders.push(file);
        continue;
      }
      const opening = firstStatement(source);
      const isClient = /^\s*["']use client["']\s*;?\s*$/m.test(source);
      if (opening !== 'import "server-only";' || isClient) notServerOnly.push(file);
    }
    expect(
      offenders,
      "A new module imports src/lib/graph. That is a WIRING DECISION, not a refactor: add it to " +
        "ALLOWED_IMPORTERS above with the C-8 client/server boundary lens applied to it — " +
        "`npm run build` is the only other gate that catches a graph import reaching a client."
    ).toEqual([]);
    expect(
      notServerOnly,
      "An allowed importer of src/lib/graph is not structurally server-only. The graph tree " +
        "pulls `withOrg → db → pg`; an importer that a client component can reach breaks the " +
        "build with \"Can't resolve 'dns'/'fs'\" while tsc and vitest stay green (C-8)."
    ).toEqual([]);
    // FALSIFY THE ALLOWLIST: a stale entry (a file that no longer imports the
    // graph) would silently pre-authorize a future re-wiring nobody reviewed.
    const stale = ALLOWED_IMPORTERS.filter((file) => {
      const source = readFileSync(resolve(REPO_ROOT, file), "utf8");
      return !importsGraph.test(source);
    });
    expect(stale, "ALLOWED_IMPORTERS names a file that no longer imports the graph").toEqual([]);
  });

  it("the offender regex actually matches the import forms it claims to", () => {
    // Falsify-the-guard: a guard narrower than its claim protects nothing.
    const importsGraph = /(?:from\s+|import\s*\(?\s*|require\(\s*)["'][^"']*(?:@\/lib\/graph|(?:\.\.?\/)+(?:[\w.-]+\/)*lib\/graph)[/"']/;
    for (const sample of [
      'import { x } from "@/lib/graph/proof-graph";',
      'import "@/lib/graph/thread-id";',
      'const m = await import("@/lib/graph/checkpoint/prisma-saver");',
      'export { y } from "../lib/graph/thread-id";',
      'import { z } from "../../lib/graph/checkpoint/prisma-saver";',
      'const q = require("@/lib/graph/proof-graph");',
    ]) {
      expect(importsGraph.test(sample), `should have flagged: ${sample}`).toBe(true);
    }
    for (const sample of [
      'import { withOrg } from "@/lib/with-org";',
      '// see src/lib/graph/thread-id.ts for the scheme',
      'import { g } from "@/lib/graphql-client";',
    ]) {
      expect(importsGraph.test(sample), `should NOT have flagged: ${sample}`).toBe(false);
    }
  });
});
