import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const SCRIPT = path.resolve(process.cwd(), "scripts/migrate-deploy.mjs");
const tempDirs: string[] = [];

async function fakeBin(): Promise<{ dir: string; log: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), "billingclerk-migrate-deploy-"));
  tempDirs.push(dir);
  const log = path.join(dir, "calls.log");
  for (const command of ["npx", "npm"] as const) {
    const file = path.join(dir, command);
    await writeFile(
      file,
      `#!/bin/sh\nprintf '${command} %s\\n' "$*" >> "$CALL_LOG"\nexit "\${${command.toUpperCase()}_EXIT:-0}"\n`
    );
    await chmod(file, 0o755);
  }
  return { dir, log };
}

function runScript(binDir: string, log: string, extraEnv: Partial<NodeJS.ProcessEnv> = {}) {
  return spawnSync(process.execPath, [SCRIPT], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      CALL_LOG: log,
      MIGRATE_DATABASE_URL: "postgresql://owner.invalid/db",
      DATABASE_URL: "postgresql://rls.invalid/db",
      ...extraEnv,
    },
  });
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("production migration/seed deployment gate", () => {
  it("fails closed when a production build has no migration credential", async () => {
    const { dir, log } = await fakeBin();
    const result = runScript(dir, log, {
      VERCEL_ENV: "production",
      MIGRATE_DATABASE_URL: "",
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MIGRATE_DATABASE_URL is required");
    await expect(readFile(log, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("runs migrate, dry-run, then write before allowing a production build", async () => {
    const { dir, log } = await fakeBin();
    const result = runScript(dir, log, { VERCEL_ENV: "production" });

    expect(result.status, result.stderr).toBe(0);
    await expect(readFile(log, "utf8")).resolves.toBe(
      "npx prisma migrate deploy\n" +
        "npm run seed:payer-aliases\n" +
        "npm run seed:payer-aliases -- --write\n"
    );
  });

  it("fails closed before either seed when migration fails", async () => {
    const { dir, log } = await fakeBin();
    const result = runScript(dir, log, { VERCEL_ENV: "production", NPX_EXIT: "9" });

    expect(result.status).toBe(9);
    await expect(readFile(log, "utf8")).resolves.toBe("npx prisma migrate deploy\n");
  });

  it("fails closed before promotion when the seed fails", async () => {
    const { dir, log } = await fakeBin();
    const result = runScript(dir, log, { VERCEL_ENV: "production", NPM_EXIT: "7" });

    expect(result.status).toBe(7);
    await expect(readFile(log, "utf8")).resolves.toBe(
      "npx prisma migrate deploy\n" + "npm run seed:payer-aliases\n"
    );
  });

  it("keeps non-production migration behavior without mutating alias rows", async () => {
    const { dir, log } = await fakeBin();
    const result = runScript(dir, log, { VERCEL_ENV: "preview" });

    expect(result.status, result.stderr).toBe(0);
    await expect(readFile(log, "utf8")).resolves.toBe("npx prisma migrate deploy\n");
  });
});
