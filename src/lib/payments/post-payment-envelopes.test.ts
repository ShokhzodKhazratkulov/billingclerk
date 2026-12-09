import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = (relative: string) =>
  readFileSync(join(process.cwd(), relative), "utf8");

/**
 * ACC-1 rewired several established writers into postPayment. This matrix pins
 * the outer exactly-once/audit/tenant envelope at each boundary so a future
 * refactor cannot keep the inner money call while silently dropping the command
 * identity or audit side effect around it.
 */
describe("ACC-1 legacy writer envelopes", () => {
  it("keeps web payment posting tenant-scoped, request-idempotent, and critically audited", () => {
    const route = source("src/app/api/payments/route.ts");
    expect(route).toContain("withOrg(org.orgId");
    expect(route).toContain("requestId: body.requestId");
    expect(route).toContain("await logActionCritical");
    expect(route.indexOf("postPayment(")).toBeLessThan(route.indexOf("await logActionCritical"));
  });

  it("keeps legacy load PUT under its stale-state lock, request key, tenant tx, and audit", () => {
    const route = source("src/app/api/loads/route.ts");
    const adapter = source("src/lib/loads/update-payment.ts");
    expect(route).toContain("withOrg(org.orgId");
    expect(route).toContain("lockAndAssertLoadPaymentStateTx");
    expect(route).toContain("requestId: `load-put:${randomUUID()}`");
    expect(route).toContain("await auditLoadUpdateTx");
    expect(adapter).toContain("requestId: args.requestId");
    expect(adapter).toContain("await postPayment");
  });

  it("keeps reconciliation evidence identity, consume CAS, and audit in one handler", () => {
    const handler = source("src/lib/inbox/actions/handlers/recon-common.ts");
    expect(handler).toContain("requestId: `payment-evidence:${subject.evidence.id}:receipt`");
    expect(handler).toContain("paymentEvidenceId: subject.evidence.id");
    expect(handler).toContain("await tx.paymentEvidence.updateMany");
    expect(handler).toContain("await logAction");
  });

  it("keeps mobile command replay ahead of its ledger write and audit", () => {
    const mobile = source("src/lib/mobile/finance-mutations.ts");
    expect(mobile).toContain("takeAdvisoryXactLock");
    expect(mobile).toContain("mobileFinanceCommand.findFirst");
    expect(mobile).toContain("requestId: `mobile-finance:${input.requestId}`");
    expect(mobile).toContain("mobileFinanceCommand.create");
    expect(mobile).toContain("await logAction");
    expect(mobile.indexOf("mobileFinanceCommand.findFirst")).toBeLessThan(
      mobile.indexOf("await markPaidTx"),
    );
  });

  it("keeps Telegram callback identity, tenant scope, and same-transaction audit", () => {
    const bot = source("src/lib/telegram/bot.ts");
    const adapter = source("src/lib/telegram/mark-paid.ts");
    expect(bot).toContain("withOrg(ctx.orgId");
    expect(bot).toContain("ctx.callbackQuery.id");
    expect(adapter).toContain("requestId: `telegram-callback:${requestId}`");
    expect(adapter).toContain("await postPayment");
    expect(adapter).toContain("await logAction");
  });

  it("keeps the audit booking script delegated to the executable atomic envelope", () => {
    const audit = source("scripts/audit/book-confirmed-payments.mts");
    const envelope = source("src/lib/payments/book-confirmed-payment.ts");
    expect(audit).toContain("await withOrg(orgId");
    // Each audit run books under its own id (--audit-id): one id for every audit made a later
    // audit's receipt dedupe silently against an earlier run's posting (billing audit 2026-09-10).
    expect(audit).toContain("requestId: `billing-audit-${auditId.replace(/-/g, \"\")}:${d.financialsId}`");
    expect(audit).toContain("await bookConfirmedPaymentTx(tx, orgId, actor");
    // Decisions come from a pre-loop snapshot; the envelope must re-decide on the locked live row
    // (the behaviour itself is tested in book-confirmed-payment.test.ts).
    expect(audit).toContain("onlyIfUnpaid: true");
    expect(envelope).toContain("await markPaidTx");
    expect(envelope).toContain("await logActionCritical");
  });

  it("keeps amountless QBO inference outside the ledger", () => {
    const qbo = source("src/lib/qbo/invoice-sync.ts");
    expect(qbo).not.toMatch(/\bpostPayment\s*\(/);
    expect(qbo).not.toMatch(/\bmarkPaidTx\s*\(/);
  });
});
