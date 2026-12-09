import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import type pg from "pg";

const execFileAsync = promisify(execFile);

/** Match the runtime grants after replaying the complete migration chain. */
export async function bootstrapCutoverRuntimeGrants(owner: pg.Client): Promise<void> {
  await owner.query(`
        GRANT USAGE ON SCHEMA public TO rls_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rls_app;
        REVOKE UPDATE, DELETE, TRUNCATE ON public."PtiSubmissionFence" FROM rls_app;
        REVOKE DELETE ON "InvoicePayment", "RemittanceBatch" FROM rls_app;
        GRANT EXECUTE ON FUNCTION public.acc1_canonical_writes_enabled() TO rls_app
      `);
}

export function isLocalDisposableDatabase(value: string | undefined): boolean {
  if (!value) return false;
  const url = new URL(value);
  const database = decodeURIComponent(url.pathname.slice(1));
  return ["localhost", "127.0.0.1", "::1"].includes(url.hostname) &&
    database.startsWith("billingclerk_");
}

export function databaseUrl(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

export function identifier(value: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) {
    throw new Error(`unsafe generated database identifier: ${value}`);
  }
  return `"${value}"`;
}

export function runReconciler(connectionString: string, ...args: string[]) {
  return execFileAsync(
    path.join(process.cwd(), "node_modules", ".bin", "tsx"),
    [path.join(process.cwd(), "scripts", "acc1-reconcile-payment-cache.mts"), ...args],
    {
      cwd: process.cwd(),
      env: { ...process.env, ACC1_DATABASE_URL: connectionString },
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
}

export function jsonLines(stdout: string): Array<Record<string, unknown>> {
  return stdout.split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
