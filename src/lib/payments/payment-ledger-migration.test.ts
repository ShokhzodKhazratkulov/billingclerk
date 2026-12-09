import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACTOR_KINDS,
  PAYMENT_DIRECTIONS,
  PAYMENT_METHODS,
  SHORT_PAY_REASON_CODES,
} from "./payment-vocabulary";

const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
const migration = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20260831100000_acc1_payment_ledger/migration.sql"
  ),
  "utf8"
);
const catchup = readFileSync(
  join(process.cwd(), "scripts/acc1-reconcile-payment-cache.mts"),
  "utf8",
);

function constraintBlock(name: string): string {
  const start = migration.indexOf(`CONSTRAINT "${name}"`);
  expect(start, `${name} missing`).toBeGreaterThan(-1);
  const nextConstraint = migration.indexOf("CONSTRAINT \"", start + name.length + 14);
  const createBoundary = migration.indexOf("\n);", start);
  const end =
    nextConstraint === -1 || nextConstraint > createBoundary
      ? createBoundary
      : nextConstraint;
  return migration.slice(start, end);
}

function quotedValues(name: string): string[] {
  return [...constraintBlock(name).matchAll(/'([^']+)'/g)].map(
    (match) => match[1]
  );
}

function policyCommands(table: "InvoicePayment" | "RemittanceBatch"): string[] {
  return [
    ...migration.matchAll(
      new RegExp(
        `CREATE\\s+POLICY\\s+[^\\s]+\\s+ON\\s+public\\."${table}"([\\s\\S]*?);`,
        "gi"
      )
    ),
  ].map(
    (match) =>
      /\bFOR\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i
        .exec(match[1])?.[1]
        ?.toUpperCase() ?? "ALL"
  );
}

function modelBlock(name: string): string {
  const start = schema.indexOf(`model ${name} {`);
  expect(start, `${name} model missing`).toBeGreaterThan(-1);
  const end = schema.indexOf("\n}", start);
  return schema.slice(start, end);
}

describe("ACC-1 payment-ledger migration contract", () => {
  it("keeps Prisma money, relations, and composite tenant keys explicit", () => {
    const financials = modelBlock("Financials");
    const payment = modelBlock("InvoicePayment");
    const batch = modelBlock("RemittanceBatch");

    expect(financials).toContain("writeOffCents");
    expect(financials).toContain("payments");
    expect(financials).toContain("@@unique([orgId, id])");
    expect(payment).toContain(
      "@relation(fields: [orgId, financialsId], references: [orgId, id], onDelete: Restrict)"
    );
    expect(payment).toContain(
      "@relation(\"PaymentReversal\", fields: [orgId, reversesPaymentId], references: [orgId, id], onDelete: Restrict)"
    );
    expect(payment).toContain("@@unique([orgId, reversesPaymentId])");
    expect(payment).toContain("requestId");
    expect(payment).toContain("@@unique([orgId, requestId])");
    expect(payment).toContain("@@index([orgId, claimId])");
    expect(batch).toContain("@@unique([orgId, id])");
    expect(batch).toContain("requestId");
    expect(batch).toContain("@@unique([orgId, requestId])");
    expect(payment).not.toMatch(/\b(?:Float|Decimal)\b/);
    expect(batch).not.toMatch(/\b(?:Float|Decimal)\b/);
  });

  it("matches every closed database vocabulary to the zero-server-import constants", () => {
    expect(quotedValues("InvoicePayment_direction_check")).toEqual([
      ...PAYMENT_DIRECTIONS,
    ]);
    expect(quotedValues("InvoicePayment_method_check")).toEqual([
      ...PAYMENT_METHODS,
    ]);
    expect(quotedValues("InvoicePayment_actorKind_check")).toEqual([
      ...ACTOR_KINDS,
    ]);
    expect(quotedValues("InvoicePayment_shortPayReasonCode_check")).toEqual([
      ...SHORT_PAY_REASON_CODES,
    ]);
    expect(quotedValues("RemittanceBatch_method_check")).toEqual([
      ...PAYMENT_METHODS,
    ]);
    expect(quotedValues("RemittanceBatch_status_check")).toEqual([
      "open",
      "balanced",
      "discrepant",
      "voided",
    ]);
  });

  it("forces tenant RLS, exposes only select/insert/update, and defends hard delete", () => {
    for (const table of ["InvoicePayment", "RemittanceBatch"] as const) {
      expect(migration).toContain(
        `ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY`
      );
      expect(migration).toContain(
        `ALTER TABLE public."${table}" FORCE ROW LEVEL SECURITY`
      );
      expect(policyCommands(table)).toEqual(["SELECT", "INSERT", "UPDATE"]);
      expect(migration).toContain(
        `REVOKE DELETE ON public."${table}" FROM rls_app`
      );
      expect(migration).toContain(
        `GRANT SELECT, INSERT, UPDATE ON public."${table}" TO rls_app`
      );
    }
  });

  it("uses composite tenant FKs and durable request/evidence unique slots", () => {
    for (const columns of [
      '"orgId", "financialsId"',
      '"orgId", "remittanceBatchId"',
      '"orgId", "claimId"',
      '"orgId", "reversesPaymentId"',
    ]) {
      expect(migration).toContain(`FOREIGN KEY (${columns})`);
    }
    expect(migration).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "Financials_orgId_id_key"'
    );
    expect(migration).toContain(
      'CONSTRAINT "InvoicePayment_orgId_id_key" UNIQUE ("orgId", "id")'
    );
    expect(migration).toContain(
      'CONSTRAINT "InvoicePayment_orgId_requestId_key" UNIQUE ("orgId", "requestId")'
    );
    expect(migration).toContain(
      'CONSTRAINT "RemittanceBatch_orgId_requestId_key" UNIQUE ("orgId", "requestId")'
    );
    expect(migration).not.toContain("InvoicePayment_active_dedup_key");
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX "InvoicePayment_active_evidence_key"[\s\S]*?WHERE "voidedAt" IS NULL[\s\S]*?"paymentEvidenceId" IS NOT NULL/
    );
    expect(migration).toContain(
      'CREATE UNIQUE INDEX "InvoicePayment_orgId_reversesPaymentId_key"'
    );
    expect(migration).toContain('CREATE INDEX "InvoicePayment_orgId_claimId_idx"');
  });

  it("puts money shape, provenance, and append-only rules in PostgreSQL", () => {
    for (const name of [
      "InvoicePayment_amountCents_check",
      "InvoicePayment_requestId_check",
      "InvoicePayment_feeCents_check",
      "InvoicePayment_fee_receipt_only_check",
      "InvoicePayment_shortpay_reason_required_check",
      "InvoicePayment_shortpay_reason_forbidden_check",
      "InvoicePayment_reversal_id_check",
      "InvoicePayment_void_shape_check",
      "InvoicePayment_user_email_check",
      "InvoicePayment_claim_damage_only_check",
      "InvoicePayment_recon_evidence_check",
      "RemittanceBatch_statedTotalCents_check",
      "RemittanceBatch_requestId_check",
      "RemittanceBatch_void_check",
    ]) {
      expect(migration).toContain(`CONSTRAINT "${name}"`);
    }
    expect(migration).toContain("CREATE FUNCTION public.guard_invoice_payment_update()");
    expect(migration).toContain("InvoicePayment economic fields are immutable");
    expect(migration).toContain("InvoicePayment permits only a one-way soft void");
    expect(migration).toContain("InvoicePayment reversal rows are immutable");
    expect(migration).toContain("CREATE FUNCTION public.guard_remittance_batch_update()");
    expect(migration).toContain("RemittanceBatch economic fields are immutable");
    expect(migration).toContain("RemittanceBatch status % does not match derived status %");
    expect(constraintBlock("InvoicePayment_user_email_check")).toContain(
      '"postedByUserId" IS NULL'
    );
  });

  it("backfills every measured legacy cache from paidDate and proves zero drift", () => {
    const start = migration.indexOf("DO $backfill$");
    const end = migration.indexOf("-- Step 5:", start);
    const backfill = migration.slice(start, end);

    expect(backfill).toContain("FROM pg_temp.acc1_backfill_source");
    expect(backfill).not.toContain('FROM public."Financials"');
    expect(backfill).toContain('WHERE "paidDate" IS NULL');
    expect(backfill).toContain('WHERE "paidAmountCents" <= 0');
    expect(backfill).toContain("f.\"paidDate\", 'backfill'");
    expect(backfill).toContain(
      "'acc1-backfill:' || md5(f.\"orgId\" || '|' || f.\"id\")"
    );
    expect(backfill).not.toContain('f."updatedAt"');
    expect(backfill).toContain("v_inserted <> v_source_count");
    const materialize = migration.indexOf(
      "CREATE TEMP TABLE pg_temp.acc1_backfill_source",
    );
    const lockedInsert = migration.indexOf(
      "INSERT INTO pg_temp.acc1_backfill_source",
      materialize,
    );
    const firstRescan = migration.indexOf("DO $backfill$", lockedInsert);
    expect(materialize).toBeGreaterThan(-1);
    expect(lockedInsert).toBeGreaterThan(materialize);
    expect(migration.slice(lockedInsert, firstRescan)).toContain("FOR UPDATE");
    expect(migration).toMatch(
      /UPDATE public\."Financials" f[\s\S]*?WHERE EXISTS \([\s\S]*?pg_temp\.acc1_backfill_source/,
    );

    expect(migration).toMatch(
      /"paidAmountCents" = COALESCE\(\([\s\S]*?"direction" = 'receipt'[\s\S]*?"voidedAt" IS NULL/
    );
    expect(migration).toMatch(
      /"writeOffCents" = COALESCE\(\([\s\S]*?"direction" IN \('shortpay', 'adjustment'\)[\s\S]*?"voidedAt" IS NULL/
    );
    expect(migration).toContain("v_cache_drift > 0");
  });

  it("releases the Financials DDL lock early and requires a measured two-sweep cutover", () => {
    const addColumn = migration.indexOf(
      'ALTER TABLE public."Financials" ADD COLUMN IF NOT EXISTS "writeOffCents"'
    );
    const firstCommit = migration.indexOf("COMMIT;", addColumn);
    const parentIndex = migration.indexOf(
      'CREATE UNIQUE INDEX IF NOT EXISTS "Financials_orgId_id_key"'
    );
    const createPayment = migration.indexOf('CREATE TABLE public."InvoicePayment"');
    expect(addColumn).toBeGreaterThan(-1);
    expect(firstCommit).toBeGreaterThan(addColumn);
    expect(parentIndex).toBeGreaterThan(firstCommit);
    expect(createPayment).toBeGreaterThan(parentIndex);

    expect(catchup).toContain("--phase=fork|pre-promotion|post-promotion");
    expect(catchup).toContain("--ack=ACC1_CACHE_TO_LEDGER");
    expect(catchup).toContain("FOR UPDATE");
    expect(catchup).toContain("remainingDrift");
    expect(catchup).toContain("--activate");
    expect(catchup).toContain("ACC1_OLD_DEPLOYMENT_DRAINED");
    expect(migration).toContain("acc1:payment-ledger:canonical-writes");
  });

  it("fences stale paid inserts and gross edits without blocking first invoice numbering", () => {
    expect(migration).toContain(
      'BEFORE INSERT OR UPDATE ON public."Financials"',
    );
    expect(migration).toContain('NEW."invoiceStatus" = \'Paid\'');
    expect(migration).toContain('NEW."grossRate" IS DISTINCT FROM OLD."grossRate"');
    expect(migration).toContain(
      'NOT (OLD."invoiceNumber" IS NULL AND NEW."invoiceNumber" IS NOT NULL)',
    );
    expect(migration).toContain(
      "ACC-1 legacy payment insert is fenced after activation",
    );
  });
});
