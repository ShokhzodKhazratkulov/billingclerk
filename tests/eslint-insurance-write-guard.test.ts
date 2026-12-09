import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { insurancePolicy: { update: (a: unknown) => Promise<unknown> } }) { await tx.insurancePolicy.update({}); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct InsurancePolicy write"));
describe("eslint insurance-write guard", () => {
  it("flags any file but the sanctioned writer — including the other single writers' exempt blocks", async () => {
    expect(await has("src/lib/insurance/__fixture__.ts")).toBe(true);
    expect(await has("src/lib/fuel/write.ts")).toBe(true);
    expect(await has("src/lib/drug-alcohol/write.ts")).toBe(true);
    expect(await has("src/lib/roadside/write.ts")).toBe(true);
    expect(await has("src/lib/insurance/write.ts")).toBe(false);
    const da = await eslint.lintText(`export async function f(tx: { drugAlcoholTest: { create: (a: unknown) => Promise<unknown> } }) { await tx.drugAlcoholTest.create({}); }`, { filePath: "src/lib/insurance/write.ts" });
    expect(da[0]!.messages.some((m) => m.message.includes("Direct DrugAlcoholTest/DrugAlcoholPoolMembership write"))).toBe(true);
  });
});
