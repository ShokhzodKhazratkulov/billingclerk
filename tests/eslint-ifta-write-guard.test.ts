import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { iftaMileageEntry: { upsert: (a: unknown) => Promise<unknown> } }) { await tx.iftaMileageEntry.upsert({}); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct IftaMileageEntry write"));
describe("eslint ifta-write guard", () => {
  it("flags any file but the sanctioned writer — the other writers' exemption blocks included (F4)", async () => {
    expect(await has("src/lib/ifta/__fixture__.ts")).toBe(true);
    expect(await has("src/app/api/fleet/ifta/__fixture__/route.ts")).toBe(true);
    expect(await has("src/lib/fuel/write.ts")).toBe(true);
    expect(await has("src/lib/escrow/write.ts")).toBe(true);
    expect(await has("src/lib/ifta/write.ts")).toBe(false);
  });
  it("the ifta writer still carries the fuel ban", async () => {
    const fuel = `export async function f(tx: { fuelTransaction: { create: (a: unknown) => Promise<unknown> } }) { await tx.fuelTransaction.create({}); }`;
    const messages = (await eslint.lintText(fuel, { filePath: "src/lib/ifta/write.ts" }))[0]!.messages;
    expect(messages.some((m) => m.message.includes("Direct FuelTransaction write"))).toBe(true);
  });
});
