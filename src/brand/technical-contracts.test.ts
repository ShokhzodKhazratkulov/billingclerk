import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("Haulspan technical-lineage boundary", () => {
  it("preserves the TMS runtime identifiers that the public rebrand must not rename", () => {
    const packageManifest = JSON.parse(source("package.json")) as { name?: unknown };

    expect(packageManifest.name).toBe("billingclerk");
    // 2026-09-07 domain cutover: the canonical-origin fallback moved to the
    // owned domain; the retired Vercel host must not come back as a fallback.
    expect(source("src/lib/app-url.ts")).toContain('"https://haulspan.app"');
    expect(source("src/lib/app-url.ts")).not.toContain("billing-clerk.vercel.app\"");
    expect(source("src/lib/gmail/types.ts")).toContain(
      'GMAIL_LABEL_PREFIX = "BillingClerk/"'
    );
    expect(source("src/components/kit/app-shell/cookie.ts")).toContain(
      'SIDEBAR_COOKIE_NAME = "bc:sidebar"'
    );
    expect(source("src/lib/email.ts")).toContain(
      '"Billing Clerk <onboarding@resend.dev>"'
    );
    expect(source("src/theme/tokens.ts").match(/cssVar: \{ key: "bc" \}/gu)).toHaveLength(2);
  });

  it("keeps the owner-narrowed token generator web-only", () => {
    const generator = source("scripts/generate-brand-tokens.mjs");

    expect(generator).not.toContain("apps/mobile");
    expect(generator).not.toContain("--mobile-output");
    expect(generator).not.toContain("mobileOutput");
  });
});
