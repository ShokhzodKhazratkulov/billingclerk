import { describe, expect, it } from "vitest";
import { authTrustedOrigins } from "./auth-trusted-origins";

describe("authTrustedOrigins", () => {
  it("trusts the exact Vercel deployment, branch, and production hosts", () => {
    expect(authTrustedOrigins({
      VERCEL_URL: "billing-clerk-abc-clarityclaimai.vercel.app",
      VERCEL_BRANCH_URL: "billing-clerk-git-main-clarityclaimai.vercel.app",
      VERCEL_PROJECT_PRODUCTION_URL: "billing-clerk.vercel.app",
    })).toEqual(expect.arrayContaining([
      "https://billing-clerk-abc-clarityclaimai.vercel.app",
      "https://billing-clerk-git-main-clarityclaimai.vercel.app",
      "https://billing-clerk.vercel.app",
    ]));
  });

  it("keeps explicit origins and removes duplicates", () => {
    const origins = authTrustedOrigins({
      BETTER_AUTH_TRUSTED_ORIGINS: " https://app.example.com,https://app.example.com ",
    });
    expect(origins.filter((origin) => origin === "https://app.example.com")).toHaveLength(1);
    expect(origins).toEqual(expect.arrayContaining(["billingclerk://", "billingclerk://*"]));
  });

  it.each([
    "https://billing-clerk.vercel.app",
    "billing-clerk.vercel.app.evil.example",
    "billing-clerk.vercel.app/path",
    "user@billing-clerk.vercel.app",
    "billing clerk.vercel.app",
  ])("does not derive a trusted Vercel origin from %s", (value) => {
    expect(authTrustedOrigins({ VERCEL_URL: value }))
      .toEqual(["billingclerk://", "billingclerk://*"]);
  });
});
