/**
 * Regression test for the roadside single-writer lint guard
 * (`NO_DIRECT_ROADSIDE_WRITE` in eslint.config.mjs — ARCH-SPEC-tree2 §4.7).
 * Same shape as tests/eslint-agent-action-guard.test.ts: the REAL
 * eslint.config.mjs run programmatically via `ESLint#lintText` against
 * synthetic source pinned to specific relative paths; nothing is written to
 * disk.
 *
 * Case (c) is the refute-round F4 finding: the file carries TEN per-file
 * `no-restricted-syntax` override arrays and each RE-LISTS every selector it
 * still wants, so a block left out silently loses the roadside ban. A file
 * governed by the AgentAction-writer block (src/lib/ar-agent/
 * proposal-hygiene.ts) and one governed by the printable-table block must
 * both still get the roadside error; only src/lib/roadside/write.ts is
 * exempt, and there every OTHER guard stays on.
 */
import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const projectRoot = resolve(import.meta.dirname, "..");
const ROADSIDE_MESSAGE_FRAGMENT = "Direct RoadsideInspection/RoadsideViolation write";

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({ cwd: projectRoot, overrideConfigFile: resolve(projectRoot, "eslint.config.mjs") });
});

async function lint(source: string, relativeFilePath: string) {
  const results = await eslint.lintText(source, { filePath: relativeFilePath });
  return results[0]!.messages;
}

function hasRoadsideViolation(messages: { ruleId: string | null; message: string }[]): boolean {
  return messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(ROADSIDE_MESSAGE_FRAGMENT));
}

const WRITER_SOURCE = `
  export async function writeViaTx(tx: {
    roadsideViolation: { create: (args: unknown) => Promise<unknown> };
    roadsideInspection: { updateManyAndReturn: (args: unknown) => Promise<unknown> };
  }) {
    await tx.roadsideViolation.create({ data: {} });
    await tx.roadsideInspection.updateManyAndReturn({ where: {}, data: {} });
  }
`;

describe("eslint roadside-write guard (no-restricted-syntax: NO_DIRECT_ROADSIDE_WRITE)", () => {
  it("(a) flags a brand-new file writing tx.roadsideViolation.create / roadsideInspection.updateManyAndReturn", async () => {
    expect(hasRoadsideViolation(await lint(WRITER_SOURCE, "src/lib/roadside/__eslint_fixture_second_writer__.ts"))).toBe(true);
    expect(hasRoadsideViolation(await lint(WRITER_SOURCE, "src/app/api/safety/roadside/__eslint_fixture__/route.ts"))).toBe(true);
  });

  it("(b) does NOT flag the sanctioned writer src/lib/roadside/write.ts — while the compliance ban still applies there", async () => {
    const messages = await lint(WRITER_SOURCE, "src/lib/roadside/write.ts");
    expect(hasRoadsideViolation(messages)).toBe(false);
    const compliance = await lint(
      `export async function f(tx: { complianceDoc: { create: (a: unknown) => Promise<unknown> } }) { await tx.complianceDoc.create({}); }`,
      "src/lib/roadside/write.ts"
    );
    expect(compliance.some((m) => m.message.includes("Direct ComplianceDoc/ComplianceDocVersion write"))).toBe(true);
  });

  it("(c) F4 REGRESSION GUARD: every per-file override block still carries the roadside ban", async () => {
    for (const path of [
      "src/lib/ar-agent/proposal-hygiene.ts", // AgentAction-writer block
      "src/lib/ar-agent/execute.ts", // AR writer + raw-compare block
      "src/lib/ar-agent/propose.ts", // AR outcome consumer block
      "src/lib/ar-agent/outcome.ts", // vocabulary home block
      "src/lib/needs-attention/project.ts",
      "src/lib/needs-attention/command-store.ts",
      "src/lib/compliance/write.ts",
      "src/lib/compliance/alert-marker.ts",
      "src/components/statement-document.tsx", // printable-table block
      "src/components/ui/__eslint_fixture__.tsx",
    ]) {
      expect(hasRoadsideViolation(await lint(WRITER_SOURCE, path)), path).toBe(true);
    }
  });
});
