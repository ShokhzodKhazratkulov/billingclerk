/**
 * Regression test for the work-order single-writer lint guard
 * (`NO_DIRECT_WORK_ORDER_WRITE` in eslint.config.mjs). The REAL config run
 * programmatically via `ESLint#lintText` against synthetic source pinned to
 * paths; nothing is written to disk. The per-file override arrays each
 * RE-LIST every selector, so a block left out silently loses the ban —
 * cases (a)/(c) pin the composed blocks, (b) pins the one exemption.
 */
import { ESLint } from "eslint";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const projectRoot = resolve(import.meta.dirname, "..");
const FRAGMENT = "Direct WorkOrder/WorkOrderLine write";
let eslint: ESLint;
beforeAll(() => { eslint = new ESLint({ cwd: projectRoot, overrideConfigFile: resolve(projectRoot, "eslint.config.mjs") }); });
async function lint(source: string, relativeFilePath: string) {
  return (await eslint.lintText(source, { filePath: relativeFilePath }))[0]!.messages;
}
const has = (messages: { ruleId: string | null; message: string }[]) =>
  messages.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(FRAGMENT));
const SOURCE = `
  export async function f(tx: { workOrderLine: { create: (a: unknown) => Promise<unknown> }; workOrder: { updateManyAndReturn: (a: unknown) => Promise<unknown> } }) {
    await tx.workOrderLine.create({ data: {} });
    await tx.workOrder.updateManyAndReturn({ where: {}, data: {} });
  }
`;

describe("eslint work-order-write guard", () => {
  it("(a) flags a new file and a route", async () => {
    expect(has(await lint(SOURCE, "src/lib/maintenance/__fixture__.ts"))).toBe(true);
    expect(has(await lint(SOURCE, "src/app/api/maintenance/work-orders/__fixture__/route.ts"))).toBe(true);
  });
  it("(b) does NOT flag src/lib/maintenance/write.ts, where the roadside ban still applies", async () => {
    expect(has(await lint(SOURCE, "src/lib/maintenance/write.ts"))).toBe(false);
    const roadside = await lint(`export async function g(tx: { roadsideViolation: { create: (a: unknown) => Promise<unknown> } }) { await tx.roadsideViolation.create({}); }`, "src/lib/maintenance/write.ts");
    expect(roadside.some((m) => m.message.includes("Direct RoadsideInspection/RoadsideViolation write"))).toBe(true);
  });
  it("(c) files governed by other per-file blocks still get the ban", async () => {
    expect(has(await lint(SOURCE, "src/lib/roadside/write.ts"))).toBe(true);
    expect(has(await lint(SOURCE, "src/components/invoice-document.tsx"))).toBe(true);
    expect(has(await lint(SOURCE, "src/lib/compliance/write.ts"))).toBe(true);
  });
});
