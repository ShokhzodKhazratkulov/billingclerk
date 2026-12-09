/**
 * Regression coverage for C-21's spelling-independent handler → engine guard.
 * Drive the real flat ESLint config against a synthetic handler path so an
 * alias-to-relative import rewrite cannot silently restore the runtime cycle.
 */
import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const projectRoot = resolve(import.meta.dirname, "..");
const verifyHandlerPath = "src/lib/needs-attention/handlers/verify.ts";
const messageFragment = "dynamically import specialist decision engines";

let eslint: ESLint;

beforeAll(() => {
  eslint = new ESLint({
    cwd: projectRoot,
    overrideConfigFile: resolve(projectRoot, "eslint.config.mjs"),
  });
});

async function messagesFor(source: string, handlerPath = verifyHandlerPath) {
  const results = await eslint.lintText(source, { filePath: handlerPath });
  return results[0]!.messages;
}

async function hasCycleViolation(source: string, handlerPath = verifyHandlerPath): Promise<boolean> {
  return (await messagesFor(source, handlerPath)).some(
    (message) =>
      message.ruleId === "no-restricted-imports" && message.message.includes(messageFragment)
  );
}

describe("eslint C-21 handler-to-engine import guard", () => {
  it.each([
    [
      "verification",
      "src/lib/needs-attention/handlers/verify.ts",
      'import { decideVerifyAction } from "@/lib/verify-agent/decide";',
    ],
    [
      "reconciliation",
      "src/lib/needs-attention/handlers/recon.ts",
      'import { decideReconAction } from "@/lib/recon-agent/decide";',
    ],
    [
      "AR",
      "src/lib/needs-attention/handlers/ar.ts",
      'import { decideAgentAction } from "@/lib/ar-agent/decide";',
    ],
  ])("scopes the guard to the %s handler", async (_label, handlerPath, source) => {
    await expect(hasCycleViolation(source, handlerPath)).resolves.toBe(true);
  });

  it.each([
    ["relative", 'import { decideVerifyAction } from "../../verify-agent/decide";'],
    ["relative with extension", 'import { decideVerifyAction } from "../../verify-agent/decide.ts";'],
  ])("rejects a static value import written as %s", async (_label, source) => {
    await expect(hasCycleViolation(source)).resolves.toBe(true);
  });

  it("permits type-only imports through both alias and relative spellings", async () => {
    await expect(
      hasCycleViolation(
        'import type { VerifyDecision } from "@/lib/verify-agent/decide";\n' +
          'import type { ReconDecision } from "../../recon-agent/decide";'
      )
    ).resolves.toBe(false);
  });

  it("permits the required call-time dynamic import", async () => {
    await expect(
      hasCycleViolation(
        'export async function decide() { return import("@/lib/verify-agent/decide"); }'
      )
    ).resolves.toBe(false);
  });
});
