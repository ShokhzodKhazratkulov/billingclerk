interface TrustedOriginEnv {
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
  VERCEL_URL?: string;
  VERCEL_BRANCH_URL?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
}

function vercelDeploymentOrigin(value: string | undefined): string | null {
  const host = value?.trim().toLowerCase();
  if (!host || host.includes("://") || /[\s/@?#]/.test(host)) return null;
  try {
    const url = new URL(`https://${host}`);
    if (url.port || !url.hostname.endsWith(".vercel.app")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Better Auth must accept the immutable Vercel deployment URL as well as the
 * canonical alias. Vercel's dashboard and rollback links open that URL, and
 * rejecting it made legitimate sign-ins fail with `Invalid origin`.
 */
export function authTrustedOrigins(
  env: TrustedOriginEnv = {
    BETTER_AUTH_TRUSTED_ORIGINS: process.env.BETTER_AUTH_TRUSTED_ORIGINS,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
  }
): string[] {
  const origins = new Set(["billingclerk://", "billingclerk://*"]);
  for (const origin of env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",") ?? []) {
    const trimmed = origin.trim();
    if (trimmed) origins.add(trimmed);
  }
  for (const value of [
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    const origin = vercelDeploymentOrigin(value);
    if (origin) origins.add(origin);
  }
  return [...origins];
}
