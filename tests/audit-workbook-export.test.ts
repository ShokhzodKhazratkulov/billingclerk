import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import * as XLSX from "xlsx";
import { afterAll, beforeAll, expect, it } from "vitest";

const root = process.cwd();
let workDir = "";

beforeAll(() => {
  const buildDir = join(root, ".audit-build");
  mkdirSync(buildDir, { recursive: true });
  workDir = mkdtempSync(join(buildDir, "workbook-export-test-"));
  writeFileSync(join(workDir, "empty.env"), "");
  writeFileSync(join(workDir, "decisions.json"), "[]");
  writeFileSync(join(workDir, "emails.json"), JSON.stringify({
    emails: [], scanned: 0, since: "2026-09-01T00:00:00Z",
  }));
  // Only database reads are replaced. The actual CLI, ESM package resolution,
  // SheetJS serialization and filesystem write all run in a fresh Node process.
  writeFileSync(join(workDir, "database.mjs"), `
    const financials = [{
      id: "qa-financials", grossRate: 12345, paidAmountCents: 0,
      invoiceStatus: "Unpaid", paidDate: null, dueDate: null,
      paymentReference: null, invoiceNumber: "QA-EXPORT-INVOICE",
      load: {
        loadNumber: "QA-EXPORT-ONLY", vin: "QA-VIN", deliveryDate: null,
        customer: { name: "Synthetic export customer" }, order: null,
      },
    }];
    const db = {
      financials: { findMany: async () => financials },
      auditLog: { findMany: async () => [] },
      paymentEvidence: { findMany: async () => [] },
      $disconnect: async () => {},
    };
    export default db;
    export const withOrg = async (orgId, operation) => {
      if (orgId !== "qa-workbook") throw new Error("Unexpected fixture organization");
      return operation(db);
    };
  `);
});

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

it.each([
  { name: "export-billing-workbook", sheets: ["Summary", "Booked", "Still Open", "Evidence", "Follow Up"] },
  { name: "export-review-workbook", sheets: ["Summary", "Proposed Bookings", "Still Open", "Follow Up", "Seen Not Applied", "Evidence"] },
])("$name writes a readable workbook through its real ESM entry point", async ({ name, sheets }) => {
  const entry = join(workDir, `${name}.mjs`);
  const output = join(workDir, `${name}.xlsx`);
  await build({
    absWorkingDir: root,
    entryPoints: [resolve(root, "scripts/audit", `${name}.mts`)],
    outfile: entry,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    alias: {
      "@": resolve(root, "src"),
      "@/lib/db": join(workDir, "database.mjs"),
      "@/lib/with-org": join(workDir, "database.mjs"),
    },
    logLevel: "silent",
  });
  execFileSync(process.execPath, [
    entry, `--out=${output}`, "--org=qa-workbook",
    `--dryrun=${join(workDir, "decisions.json")}`,
    `--emails=${join(workDir, "emails.json")}`,
  ], {
    cwd: workDir,
    // No production credentials or database URLs reach the exporter process.
    env: { NODE_ENV: "test", DOTENV_CONFIG_PATH: join(workDir, "empty.env") },
    timeout: 15_000,
    stdio: "pipe",
  });

  const workbook = XLSX.read(readFileSync(output), { type: "buffer", cellNF: true });
  expect(workbook.SheetNames).toEqual(sheets);
  expect(workbook.Sheets["Still Open"].A2.v).toBe("QA-EXPORT-ONLY");
  expect(workbook.Sheets["Still Open"].D2).toMatchObject({
    t: "n", v: 123.45, z: '#,##0.00;[Red]-#,##0.00',
  });
}, 30_000);
