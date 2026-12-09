import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const BLOCKED_PUBLIC_NAME =
  /(?:Billing Clerk|BillingClerk|Decklane|DeckTally|Axlespan|Vinspan|Exago TMS)/u;

interface TechnicalAllowlistEntry {
  line: RegExp;
  reason: string;
}

/**
 * Public branding must never reuse these technical contracts. Each exception
 * is path- and line-shaped so a new user-visible occurrence in the same file
 * still fails instead of inheriting a blanket directory exemption.
 */
const TECHNICAL_ALLOWLIST: Readonly<Record<string, TechnicalAllowlistEntry>> = {
  "e2e/haulspan-brand.spec.ts": {
    line: /Billing Clerk|BillingClerk|Decklane|DeckTally|Axlespan|Vinspan|Exago TMS/u,
    reason: "Browser acceptance test must declare the public names it rejects.",
  },
  "src/components/reports/qbo-expenses-card.tsx": {
    line: /leaving BillingClerk/u,
    reason: "Internal implementation-history comment, never rendered.",
  },
  "src/components/kit/data-table/types.ts": {
    line: /BillingClerk's public behavior/u,
    reason: "Internal migration-history comment, never rendered.",
  },
  "src/components/kit/toast.ts": {
    line: /Sonner surface BillingClerk uses/u,
    reason: "Internal adapter-lineage comment, never rendered.",
  },
  "e2e/email-label-contrast.spec.ts": {
    line: /BillingClerk\//u,
    reason: "Gmail label IDs are a compatibility contract and are not visible branding.",
  },
  "src/components/email/email-url-state.test.ts": {
    line: /BillingClerk\//u,
    reason: "Fixture locks the stable Gmail label ID contract.",
  },
  "src/lib/gmail/messages.test.ts": {
    line: /BillingClerk\//u,
    reason: "Fixture locks the stable Gmail label ID contract.",
  },
  "src/lib/gmail/types.ts": {
    line: /GMAIL_LABEL_PREFIX = "BillingClerk\/"/u,
    reason: "Existing mailboxes depend on this stable Gmail label prefix.",
  },
  "src/lib/ar-agent/inbound-parse.ts": {
    line: /BillingClerk's inbound\.ts/u,
    reason: "Internal compatibility comment, never rendered.",
  },
  "src/lib/date-presets.ts": {
    line: /BillingClerk's loadboard/u,
    reason: "Internal date-convention history, never rendered.",
  },
  "src/lib/invoice.ts": {
    line: /BillingClerk tracks Financials/u,
    reason: "Internal architecture comment, never rendered.",
  },
  "src/lib/money.ts": {
    line: /money in BillingClerk/u,
    reason: "Internal invariant comment, never rendered.",
  },
  "src/lib/email.ts": {
    line: /Billing Clerk <onboarding@resend\.dev>/u,
    reason: "Compatibility-gated sandbox sender display retained pending communications approval.",
  },
  "src/lib/email.test.ts": {
    line: /Billing Clerk <onboarding@resend\.dev>/u,
    reason: "Fixture locks the compatibility-gated sandbox sender display.",
  },
  "src/lib/hooks/use-gmail.test.ts": {
    line: /BillingClerk(?:\/|%2F)/u,
    reason: "Fixtures lock stable Gmail label IDs and their URL encoding.",
  },
  "src/lib/mileage/index.ts": {
    line: /BillingClerk/u,
    reason: "External-service User-Agent and repository URL are technical lineage.",
  },
  "src/lib/mileage/mileage.test.ts": {
    line: /BillingClerk/u,
    reason: "Fixture locks the external-service User-Agent contract.",
  },
  "src/lib/qbo/invoice-sync.ts": {
    line: /BillingClerk stores money/u,
    reason: "Internal money-boundary comment, never rendered.",
  },
  "src/lib/qbo/bill-sync.ts": {
    line: /BillingClerk stores money/u,
    reason: "Internal money-boundary comment, never rendered.",
  },
  "src/lib/qbo/pnl-sync.ts": {
    line: /BillingClerk stores money/u,
    reason: "Internal money-boundary comment, never rendered.",
  },
  "src/lib/qbo/client.ts": {
    line: /BillingClerk orgs/u,
    reason: "Internal QuickBooks tenancy comment, never rendered.",
  },
  "src/lib/qbo/realm-owner.test.ts": {
    line: /BillingClerk org/u,
    reason: "Test documentation for the stable QuickBooks tenant contract.",
  },
  "src/app/api/qbo/callback/route.ts": {
    line: /BillingClerk org/u,
    reason: "Internal QuickBooks tenancy comment, never rendered.",
  },
  "src/lib/tma/core/tokens.ts": {
    line: /BillingClerk Driver/u,
    reason: "Deferred driver/mobile token-lineage comment; mobile identity is out of scope.",
  },
  "src/lib/mcp/authorize-hook.test.ts": {
    line: /BillingClerk\\u00AD/u,
    reason: "Hostile-client security fixture, not product copy.",
  },
  "src/app/api/mobile/v1/devices/route.test.ts": {
    line: /BillingClerk\/1\.0/u,
    reason: "Deferred mobile runtime User-Agent; mobile work is out of this rollout.",
  },
  "src/app/api/mobile/v1/bootstrap/route.ts": {
    line: /name: org\?\.name \?\? "Billing Clerk"/u,
    reason: "Deferred mobile bootstrap fallback; mobile work is out of this rollout.",
  },
  "src/brand/public-name-guard.test.ts": {
    line: /Billing Clerk|BillingClerk|Decklane|DeckTally|Axlespan|Vinspan|Exago TMS/u,
    reason: "The guard must declare the names it prohibits.",
  },
  "src/brand/technical-contracts.test.ts": {
    line: /BillingClerk\/|Billing Clerk <onboarding@resend\.dev>/u,
    reason: "Regression pins the retained Gmail prefix and compatibility sender display.",
  },
};

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(fullPath);
    return /\.(?:[jt]sx?)$/u.test(entry.name) ? [fullPath] : [];
  });
}

describe("Haulspan public-name guard", () => {
  it("rejects legacy public product names outside explicit technical contracts", () => {
    const repositoryRoot = process.cwd();
    const files = ["src", "e2e"].flatMap((root) =>
      sourceFiles(path.join(repositoryRoot, root))
    );
    const violations: string[] = [];

    for (const file of files) {
      const relativePath = path.relative(repositoryRoot, file);
      const allow = TECHNICAL_ALLOWLIST[relativePath];
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (!BLOCKED_PUBLIC_NAME.test(line)) return;
          if (allow?.line.test(line)) return;
          violations.push(`${relativePath}:${index + 1}: ${line.trim()}`);
        });
    }

    expect(violations, violations.join("\n")).toEqual([]);
  });
});
