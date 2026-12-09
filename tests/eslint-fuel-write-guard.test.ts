import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { fuelTransaction: { createMany: (a: unknown) => Promise<unknown> } }) { await tx.fuelTransaction.createMany({ data: [] }); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct FuelTransaction write"));
describe("eslint fuel-write guard", () => {
  it("flags any file but the sanctioned writer", async () => {
    expect(await has("src/lib/fuel/__fixture__.ts")).toBe(true);
    expect(await has("src/lib/maintenance/write.ts")).toBe(true);
    expect(await has("src/lib/fuel/write.ts")).toBe(false);
  });
});
