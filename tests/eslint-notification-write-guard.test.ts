import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
const root = resolve(import.meta.dirname, "..");
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: root, overrideConfigFile: resolve(root, "eslint.config.mjs") }); });
const SRC = `export async function f(tx: { notificationDelivery: { createMany: (a: unknown) => Promise<unknown> }; notificationRule: { upsert: (a: unknown) => Promise<unknown> } }) { await tx.notificationDelivery.createMany({}); await tx.notificationRule.upsert({}); }`;
const has = async (path: string) => (await eslint.lintText(SRC, { filePath: path }))[0]!.messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("Direct NotificationRule/NotificationDelivery write"));
describe("eslint notification-write guard", () => {
  it("flags any file but the sanctioned writer", async () => {
    expect(await has("src/lib/notifications/dispatch.ts")).toBe(true);
    expect(await has("src/lib/insurance/write.ts")).toBe(true);
    expect(await has("src/lib/compliance/alert-marker.ts")).toBe(true);
    expect(await has("src/lib/notifications/write.ts")).toBe(false);
  });
});
