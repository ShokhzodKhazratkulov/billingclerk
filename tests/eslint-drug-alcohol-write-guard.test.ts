import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { drugAlcoholTest: { update: (a: unknown) => Promise<unknown> }; drugAlcoholPoolMembership: { create: (a: unknown) => Promise<unknown> } }) { await tx.drugAlcoholTest.update({}); await tx.drugAlcoholPoolMembership.create({}); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct DrugAlcoholTest/DrugAlcoholPoolMembership write"));
describe("eslint drug-alcohol-write guard", () => {
  it("flags any file but the sanctioned writer — and the fuel guard still applies there", async () => {
    expect(await has("src/lib/drug-alcohol/__fixture__.ts")).toBe(true);
    expect(await has("src/lib/fuel/write.ts")).toBe(true);
    expect(await has("src/app/api/safety/drug-alcohol/__fixture__/route.ts")).toBe(true);
    expect(await has("src/lib/drug-alcohol/write.ts")).toBe(false);
    const fuel = await eslint.lintText(`export async function f(tx: { fuelTransaction: { create: (a: unknown) => Promise<unknown> } }) { await tx.fuelTransaction.create({}); }`, { filePath: "src/lib/drug-alcohol/write.ts" });
    expect(fuel[0]!.messages.some((m) => m.message.includes("Direct FuelTransaction write"))).toBe(true);
  });
});
