import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { driverEscrowAccount: { updateMany: (a: unknown) => Promise<unknown> } }) { await tx.driverEscrowAccount.updateMany({}); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct DriverEscrowAccount write"));
describe("eslint escrow-write guard", () => {
  it("flags any file but the sanctioned writer — the settlements route included", async () => {
    expect(await has("src/app/api/settlements/finalize-sources.ts")).toBe(true);
    expect(await has("src/app/api/settlements/route.ts")).toBe(true);
    expect(await has("src/lib/notifications/write.ts")).toBe(true);
    expect(await has("src/lib/escrow/write.ts")).toBe(false);
  });
});
