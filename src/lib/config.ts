import prisma from "./db";
import { ACC1_CANONICAL_WRITES_KEY } from "@/lib/payments/payment-cutover";

/**
 * Config keys that are NOT secrets — their resolved value is safe to return over
 * the API (no API key / DB url / token). Used by GET /api/settings so a known
 * non-secret key returns its real value (from the AppConfig row OR the env
 * fallback) even when no row has been saved yet. Product AI has no mutable
 * model picker: one OpenRouter model is pinned in reviewed server code.
 */
export const PUBLIC_CONFIG_KEYS = new Set<string>();

/** Retired database-managed controls are ignored and cannot be recreated. */
export const RETIRED_CONFIG_KEYS = new Set<string>(["MODEL_TIER"]);

/** Global operational switches writable only by their release tooling. */
export const OPERATOR_ONLY_CONFIG_KEYS = new Set<string>([
  ACC1_CANONICAL_WRITES_KEY,
]);

/**
 * Keys that are ENV-ONLY: their value is resolved from process.env and NEVER
 * from the AppConfig DB table, and they can never be written through
 * setAppConfig / the API. AppConfig is a GLOBAL table with no orgId and no RLS
 * (docs/RLS_ACTIVATION.md), so a DB-first read let ANY org's admin overwrite a
 * platform AI key (redirect/exfil every org's traffic) or flip its isSecret
 * flag to read it back (audit finding #3). Pinning these to env kills that
 * vector even if a poisoned AppConfig row already exists — the row is ignored.
 *
 * The active OpenRouter key and retired provider-secret names remain
 * environment-only tombstones so a legacy AppConfig row can never redirect
 * traffic or be read back as plaintext. Retaining a tombstone does not activate
 * that provider; product model calls use OpenRouter only.
 */
export const ENV_ONLY_KEYS = new Set<string>([
  "BEDROCK_REGION",
  "BEDROCK_ACCESS_KEY_ID",
  "BEDROCK_SECRET_ACCESS_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
]);

export async function getAppConfig(key: string): Promise<string | null> {
  // Env-only keys NEVER touch the DB: a pre-existing OR newly-injected AppConfig
  // row for these is ignored, so the overwrite/exfil vector is dead by design.
  if (ENV_ONLY_KEYS.has(key)) {
    return process.env[key] || null;
  }
  if (RETIRED_CONFIG_KEYS.has(key)) return null;

  // 1. Check database
  const config = await prisma.appConfig.findUnique({
    where: { key }
  });

  if (config) return config.value;

  // 2. Fallback to process.env (for initial setup)
  return process.env[key] || null;
}

export async function setAppConfig(key: string, value: string, isSecret: boolean = true) {
  // Env-only keys are environment-managed; the DB write path must not exist for
  // them. The route also 403s before reaching here, but the lib is the real
  // guard (defense in depth).
  if (ENV_ONLY_KEYS.has(key)) {
    throw new Error(`${key} is environment-managed and cannot be written via the API`);
  }
  if (RETIRED_CONFIG_KEYS.has(key)) {
    throw new Error(`${key} is retired and cannot be written via the API`);
  }
  if (OPERATOR_ONLY_CONFIG_KEYS.has(key)) {
    throw new Error(`${key} is operator-managed and cannot be written via the API`);
  }
  return await prisma.appConfig.upsert({
    where: { key },
    update: { value, isSecret },
    create: { key, value, isSecret }
  });
}

export async function getAllConfigs() {
  return await prisma.appConfig.findMany({
    select: {
      key: true,
      isSecret: true,
      updatedAt: true
    }
  });
}
