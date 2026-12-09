/**
 * Regression test for the AgentAction lint guard
 * (`NO_DIRECT_AGENT_ACTION_WRITE` in eslint.config.mjs — enforces
 * NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md §0.1's "Phase 2 may not begin
 * until every AgentAction writer has an explicit projection strategy and a
 * static guard can prevent new bypass writes").
 *
 * This guard previously had ZERO regression protection: nothing would catch
 * its removal or a silent break. Follows the shape of tests/check-loc.test.ts
 * (drive the real gate against fixture input, assert it fires/doesn't) but
 * for eslint's flat-config file-pattern matching instead of
 * scripts/check-loc.mjs's own CLI.
 *
 * Runs the REAL eslint.config.mjs programmatically via the `ESLint` class
 * from the installed `eslint` package, using `ESLint#lintText` against
 * synthetic source strings pinned to specific relative `filePath`s.
 * `lintText`'s `filePath` only has to match the flat-config `files` globs for
 * override selection — the path does not need to exist on disk. So this test
 * writes and cleans up NOTHING: no fixture files are ever created, there is
 * nothing to leak into git status, and nothing here depends on this
 * machine's working tree beyond the repo's own eslint.config.mjs + installed
 * eslint package (already required by `npm run lint`).
 *
 * Case (c) below is the regression that was JUST fixed, and is the entire
 * point of this test. In flat config, a path override that sets
 * `"no-restricted-syntax": "off"` replaces the WHOLE rule entry, not just the
 * selector the override exists for. So the src/components/ui/** override
 * (meant to exempt only the <table> ban for the primitive definitions) used
 * to say `"no-restricted-syntax": "off"` outright — which silently disabled
 * the AgentAction guard for every file under src/components/ui/** too. The
 * fix makes every override re-declare the selectors it still wants instead of
 * blanket "off". Without asserting case (c), that exact shortcut — "off"
 * instead of "re-list what should stay on" — could be reintroduced by any
 * future path override (including the AgentAction-writer allowlist override,
 * which has the same shape in reverse) and nothing would notice.
 */
import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const projectRoot = resolve(import.meta.dirname, "..");

const AGENT_ACTION_MESSAGE_FRAGMENT = "Direct AgentAction write outside the approved allowlist";

// A pre-existing, real entry in eslint.config.mjs's AgentAction-writer
// allowlist override. Reusing an actual allowlisted path (rather than a
// synthetic one) means this test exercises the real override list, the same
// way tests/check-loc.test.ts reuses a real ALLOWLIST entry instead of
// duplicating one that could drift.
const ALLOWLISTED_WRITER_PATH = "src/lib/ar-agent/run.ts";

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({
    cwd: projectRoot,
    overrideConfigFile: resolve(projectRoot, "eslint.config.mjs"),
  });
});

async function lint(source: string, relativeFilePath: string) {
  const results = await eslint.lintText(source, { filePath: relativeFilePath });
  // lintText lints exactly one text input, so it always returns exactly one result.
  return results[0]!.messages;
}

function hasAgentActionViolation(
  messages: { ruleId: string | null; message: string }[]
): boolean {
  return messages.some(
    (m) => m.ruleId === "no-restricted-syntax" && m.message.includes(AGENT_ACTION_MESSAGE_FRAGMENT)
  );
}

describe("eslint AgentAction-write guard (no-restricted-syntax: NO_DIRECT_AGENT_ACTION_WRITE)", () => {
  it("(a) flags a brand-new, non-allowlisted file writing prisma.agentAction.create(...) or tx.agentAction.updateMany(...)", async () => {
    const prismaForm = `
      export async function writeViaPrisma(prisma: {
        agentAction: { create: (args: unknown) => Promise<unknown> };
      }) {
        await prisma.agentAction.create({ data: {} });
      }
    `;
    const txForm = `
      export async function writeViaTx(tx: {
        agentAction: { updateMany: (args: unknown) => Promise<unknown> };
      }) {
        await tx.agentAction.updateMany({ where: {}, data: {} });
      }
    `;
    const fixturePath = "src/lib/needs-attention/__eslint_fixture_agent_action_writer__.ts";

    expect(hasAgentActionViolation(await lint(prismaForm, fixturePath))).toBe(true);
    expect(hasAgentActionViolation(await lint(txForm, fixturePath))).toBe(true);
  });

  it("(b) does NOT flag an allowlisted writer path", async () => {
    const source = `
      export async function writeViaTx(tx: {
        agentAction: { create: (args: unknown) => Promise<unknown> };
      }) {
        await tx.agentAction.create({ data: {} });
      }
    `;

    const messages = await lint(source, ALLOWLISTED_WRITER_PATH);

    expect(hasAgentActionViolation(messages)).toBe(false);
  });

  it("(c) REGRESSION GUARD: a src/components/ui/** file (exempted from the <table> ban) still gets the AgentAction error", async () => {
    const source = `
      export async function writeViaTx(tx: {
        agentAction: { create: (args: unknown) => Promise<unknown> };
      }) {
        await tx.agentAction.create({ data: {} });
      }
    `;
    const fixturePath = "src/components/ui/__eslint_fixture_agent_action_writer__.tsx";

    const messages = await lint(source, fixturePath);

    expect(hasAgentActionViolation(messages)).toBe(true);
  });
});
