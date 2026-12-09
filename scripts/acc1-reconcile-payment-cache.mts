/**
 * ACC-1 deployment catch-up and activation gate.
 *
 * The schema migration snapshots every legacy paidAmountCents cache into the new
 * ledger. The previously promoted bundle can still write that cache or fill a
 * legacy payment reference while the new deployment builds, so release runs
 * this gate twice:
 *
 *   1. dry-run -> --write immediately before atomic promotion;
 *   2. dry-run -> --write -> dry-run after the old deployment has drained.
 *
 * Default is read-only. A write requires both --write and the explicit
 * --ack=ACC1_CACHE_TO_LEDGER token. Each candidate is re-read under the same
 * Financials FOR UPDATE lock used by canonical posting. Downward corrections
 * retain history by soft-voiding receipts and appending reversal audit rows;
 * upward corrections append only the measured delta. Short-pay/adjustment rows
 * are never inferred from the legacy cash cache. Canonical production writers
 * stay disabled in AppConfig until a zero-drift post-drain run activates them.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  ACC1_CANONICAL_WRITES_KEY,
  selectLegacyCatchupReceivedDate,
} from "../src/lib/payments/payment-cutover";
import { deriveCanonicalPaymentState } from "../src/lib/payments/payment-state";
import {
  RECEIPT_DIRECTIONS,
  WRITE_OFF_DIRECTIONS,
  isReceiptDirection,
  isWriteOffDirection,
} from "../src/lib/payments/payment-vocabulary";

const connectionString = process.env.ACC1_DATABASE_URL;
if (!connectionString) {
  throw new Error("ACC1_DATABASE_URL is required; generic DATABASE_URL is intentionally ignored");
}

const write = process.argv.includes("--write");
const activate = process.argv.includes("--activate");
const acknowledged = process.argv.includes("--ack=ACC1_CACHE_TO_LEDGER");
const drainAcknowledged = process.argv.includes(
  "--ack-old-deployment-drained=ACC1_OLD_DEPLOYMENT_DRAINED",
);
const phaseArg = process.argv.find((value) => value.startsWith("--phase="));
const phase = phaseArg?.slice("--phase=".length);
if (!phase || !["fork", "pre-promotion", "post-promotion"].includes(phase)) {
  throw new Error("--phase=fork|pre-promotion|post-promotion is required");
}
if (write && !acknowledged) {
  throw new Error("writes require --ack=ACC1_CACHE_TO_LEDGER");
}
if (activate && !write) throw new Error("--activate requires --write");
if (activate && phase === "pre-promotion") {
  throw new Error("canonical writes cannot be activated before promotion");
}
if (activate && !drainAcknowledged) {
  throw new Error(
    "activation requires --ack-old-deployment-drained=ACC1_OLD_DEPLOYMENT_DRAINED",
  );
}

const client = new pg.Client({
  connectionString,
  application_name: `acc1_reconcile_${phase}`,
});
const runId = randomUUID();
const reason = `ACC-1 ${phase} cache-to-ledger catch-up`;

interface DriftRow {
  id: string;
  orgId: string;
  grossRate: number;
  invoiceStatus: string;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
  paymentMethod: string;
  activeReceiptCents: string;
  activeReceiptCount: number;
  activeReductionCents: string;
  activeReductionCount: number;
  referenceDrift: boolean;
}

interface LockedFinancials {
  id: string;
  orgId: string;
  grossRate: number;
  invoiceStatus: string;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
  paymentMethod: string;
}

interface ActiveEconomicRow {
  id: string;
  requestId: string;
  amountCents: number;
  direction: string;
  method: string;
  referenceNumber: string | null;
  receivedDate: Date;
  remittanceBatchId: string | null;
  paymentEvidenceId: string | null;
  actorKind: string;
}

interface CanonicalSnapshot {
  paidAmountCents: number | null;
  writeOffCents: number | null;
  invoiceStatus: string;
  paidDate: Date | null;
  fullyCovered: boolean;
}

function numberFromBigint(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} is not a non-negative safe integer: ${value}`);
  }
  return parsed;
}

function canonicalSnapshot(input: {
  grossRate: number;
  invoiceStatus: string;
  paidDate: Date | null;
  paymentMethod: string;
  receiptCents: number;
  receiptCount: number;
  reductionCents: number;
  reductionCount: number;
}): CanonicalSnapshot {
  const derived = deriveCanonicalPaymentState({
    grossRate: input.grossRate,
    invoiceStatus: input.invoiceStatus,
    paymentMethod: input.paymentMethod,
    receiptCents: input.receiptCents,
    receiptCount: input.receiptCount,
    writeOffCents: input.reductionCents,
    writeOffCount: input.reductionCount,
  });
  return {
    ...derived,
    paidDate: derived.fullyCovered ? input.paidDate : null,
  };
}

function isDrift(row: DriftRow): boolean {
  const expected = canonicalSnapshot({
    grossRate: row.grossRate,
    invoiceStatus: row.invoiceStatus,
    paidDate: row.paidDate,
    paymentMethod: row.paymentMethod,
    receiptCents: numberFromBigint(row.activeReceiptCents, "active receipt total"),
    receiptCount: row.activeReceiptCount,
    reductionCents: numberFromBigint(row.activeReductionCents, "active reduction total"),
    reductionCount: row.activeReductionCount,
  });
  return row.paidAmountCents !== expected.paidAmountCents ||
    row.writeOffCents !== expected.writeOffCents ||
    row.invoiceStatus !== expected.invoiceStatus ||
    (row.paidDate?.getTime() ?? null) !== (expected.paidDate?.getTime() ?? null) ||
    (expected.fullyCovered && expected.paidDate === null) ||
    row.referenceDrift;
}

async function driftRows(): Promise<DriftRow[]> {
  const result = await client.query<DriftRow>(`
    WITH payment_totals AS (
      SELECT
        p."orgId",
        p."financialsId",
        COALESCE(SUM(p."amountCents") FILTER (
          WHERE p."direction" = ANY($1::text[]) AND p."voidedAt" IS NULL
        ), 0)::BIGINT AS "activeReceiptCents",
        COUNT(*) FILTER (
          WHERE p."direction" = ANY($1::text[]) AND p."voidedAt" IS NULL
        )::INTEGER AS "activeReceiptCount",
        COALESCE(SUM(p."amountCents") FILTER (
          WHERE p."direction" = ANY($2::text[]) AND p."voidedAt" IS NULL
        ), 0)::BIGINT AS "activeReductionCents",
        COUNT(*) FILTER (
          WHERE p."direction" = ANY($2::text[]) AND p."voidedAt" IS NULL
        )::INTEGER AS "activeReductionCount"
      FROM "InvoicePayment" p
      GROUP BY p."orgId", p."financialsId"
    )
    SELECT
      f.id,
      f."orgId",
      f."grossRate",
      f."invoiceStatus",
      f."paidAmountCents",
      f."writeOffCents",
      f."paidDate",
      f."paymentReference",
      l."paymentMethod",
      COALESCE(t."activeReceiptCents", 0)::TEXT AS "activeReceiptCents",
      COALESCE(t."activeReceiptCount", 0)::INTEGER AS "activeReceiptCount",
      COALESCE(t."activeReductionCents", 0)::TEXT AS "activeReductionCents",
      COALESCE(t."activeReductionCount", 0)::INTEGER AS "activeReductionCount",
      (
        NULLIF(f."paymentReference", '') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM "InvoicePayment" rp
          WHERE rp."orgId" = f."orgId"
            AND rp."financialsId" = f.id
            AND rp.direction = ANY($1::text[])
            AND rp."voidedAt" IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM "InvoicePayment" rp
          WHERE rp."orgId" = f."orgId"
            AND rp."financialsId" = f.id
            AND rp.direction = ANY($1::text[])
            AND rp."voidedAt" IS NULL
            AND rp."referenceNumber" IS NOT DISTINCT FROM f."paymentReference"
        )
      ) AS "referenceDrift"
    FROM "Financials" f
    JOIN "Load" l ON l.id = f."loadId" AND l."orgId" = f."orgId"
    LEFT JOIN payment_totals t
      ON t."orgId" = f."orgId" AND t."financialsId" = f.id
    WHERE f."paidAmountCents" IS NOT NULL
       OR f."writeOffCents" IS NOT NULL
       OR t."financialsId" IS NOT NULL
    ORDER BY f."orgId", f.id
  `, [[...RECEIPT_DIRECTIONS], [...WRITE_OFF_DIRECTIONS]]);
  return result.rows.filter(isDrift);
}

function isLegacyCatchupRow(row: ActiveEconomicRow): boolean {
  return row.actorKind === "backfill" &&
    row.paymentEvidenceId === null &&
    (
      row.requestId.startsWith("acc1-backfill:") ||
      row.requestId.startsWith("legacy-bridge:") ||
      row.requestId.startsWith("acc1-catchup:")
    );
}

async function reconcileOne(candidate: DriftRow): Promise<"changed" | "already-clean"> {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT set_config('app.acc1_reconcile','on',true)");
    const lockedResult = await client.query<LockedFinancials>(
      `SELECT f.id,f."orgId",f."grossRate",f."invoiceStatus",
              f."paidAmountCents",f."writeOffCents",f."paidDate",f."paymentReference",
              l."paymentMethod"
         FROM "Financials" f
         JOIN "Load" l ON l.id=f."loadId" AND l."orgId"=f."orgId"
        WHERE f.id=$1 AND f."orgId"=$2
        FOR UPDATE OF f`,
      [candidate.id, candidate.orgId],
    );
    const fin = lockedResult.rows[0];
    if (!fin) throw new Error(`Financials disappeared: ${candidate.orgId}/${candidate.id}`);

    const economicResult = await client.query<ActiveEconomicRow>(
      `SELECT id,"requestId","amountCents",direction,method,"referenceNumber","receivedDate",
              "remittanceBatchId","paymentEvidenceId","actorKind"
         FROM "InvoicePayment"
        WHERE "orgId"=$1 AND "financialsId"=$2
          AND direction = ANY($3::text[]) AND "voidedAt" IS NULL
        ORDER BY "createdAt",id
        FOR UPDATE`,
      [fin.orgId, fin.id, [...RECEIPT_DIRECTIONS, ...WRITE_OFF_DIRECTIONS]],
    );
    const activeEconomic = economicResult.rows;
    const activeReceipts = activeEconomic.filter((row) => isReceiptDirection(row.direction));
    const activeReductions = activeEconomic.filter((row) => isWriteOffDirection(row.direction));
    const currentReceiptCents = activeReceipts.reduce((sum, row) => sum + row.amountCents, 0);
    const reductionCents = activeReductions.reduce((sum, row) => sum + row.amountCents, 0);
    const targetReceiptCents = fin.paidAmountCents ?? 0;
    const referenceDrift = fin.paymentReference !== null &&
      fin.paymentReference !== "" &&
      activeReceipts.length > 0 &&
      !activeReceipts.some((row) => row.referenceNumber === fin.paymentReference);

    if (activeEconomic.some((row) => !isLegacyCatchupRow(row))) {
      throw new Error(`refuse mixed canonical/legacy receipt drift ${fin.orgId}/${fin.id}`);
    }
    if (activeReductions.length > 0) {
      throw new Error(`refuse inferred legacy write-offs ${fin.orgId}/${fin.id}`);
    }
    if (fin.paidAmountCents !== null && fin.paidAmountCents <= 0) {
      throw new Error(`refuse non-positive paid cache ${fin.orgId}/${fin.id}: ${fin.paidAmountCents}`);
    }
    if ((fin.writeOffCents ?? 0) !== reductionCents) {
      throw new Error(
        `refuse write-off drift ${fin.orgId}/${fin.id}: cache=${fin.writeOffCents} ledger=${reductionCents}`,
      );
    }
    const currentCanonical = canonicalSnapshot({
      grossRate: fin.grossRate,
      invoiceStatus: fin.invoiceStatus,
      paidDate: fin.paidDate,
      paymentMethod: fin.paymentMethod,
      receiptCents: currentReceiptCents,
      receiptCount: activeReceipts.length,
      reductionCents,
      reductionCount: activeReductions.length,
    });
    const alreadyCanonical = fin.paidAmountCents === currentCanonical.paidAmountCents &&
      fin.writeOffCents === currentCanonical.writeOffCents &&
      fin.invoiceStatus === currentCanonical.invoiceStatus &&
      (fin.paidDate?.getTime() ?? null) === (currentCanonical.paidDate?.getTime() ?? null) &&
      !(currentCanonical.fullyCovered && currentCanonical.paidDate === null);
    if (targetReceiptCents === currentReceiptCents && alreadyCanonical && !referenceDrift) {
      await client.query("COMMIT");
      return "already-clean";
    }
    const eventId = `${runId}:${randomUUID()}`;
    const affectedBatchIds = new Set<string>();
    let residualBase = currentReceiptCents;

    if (targetReceiptCents < currentReceiptCents || referenceDrift) {
      for (const receipt of activeReceipts) {
        const voided = await client.query(
          `UPDATE "InvoicePayment"
              SET "voidedAt"=now(),"voidReason"=$1
            WHERE id=$2 AND "orgId"=$3 AND "voidedAt" IS NULL`,
          [reason, receipt.id, fin.orgId],
        );
        if (voided.rowCount !== 1) {
          throw new Error(`concurrent receipt change ${fin.orgId}/${receipt.id}`);
        }
        if (receipt.remittanceBatchId) affectedBatchIds.add(receipt.remittanceBatchId);
        await client.query(
          `INSERT INTO "InvoicePayment"
            (id,"orgId","requestId","financialsId","reversesPaymentId",
             "amountCents",direction,method,"receivedDate","actorKind","voidReason")
           VALUES ($1,$2,$3,$4,$5,$6,'reversal',$7,$8,'backfill',$9)`,
          [
            randomUUID(),
            fin.orgId,
            `acc1-catchup:${eventId}:reverse:${randomUUID()}`,
            fin.id,
            receipt.id,
            receipt.amountCents,
            receipt.method,
            receipt.receivedDate,
            reason,
          ],
        );
      }
      residualBase = 0;
    }

    if (targetReceiptCents > residualBase) {
      const receivedDate = selectLegacyCatchupReceivedDate(fin.paidDate, activeReceipts);
      if (receivedDate === null) {
        throw new Error(`refuse receipt catch-up without chronology ${fin.orgId}/${fin.id}`);
      }
      await client.query(
        `INSERT INTO "InvoicePayment"
          (id,"orgId","requestId","financialsId","amountCents",direction,method,
           "referenceNumber","receivedDate","actorKind")
         VALUES ($1,$2,$3,$4,$5,'receipt','unknown',$6,$7,'backfill')`,
        [
          randomUUID(),
          fin.orgId,
          `acc1-catchup:${eventId}:receipt`,
          fin.id,
          targetReceiptCents - residualBase,
          fin.paymentReference,
          receivedDate,
        ],
      );
    }

    const expected = canonicalSnapshot({
      grossRate: fin.grossRate,
      invoiceStatus: fin.invoiceStatus,
      paidDate: fin.paidDate,
      paymentMethod: fin.paymentMethod,
      receiptCents: targetReceiptCents,
      receiptCount: targetReceiptCents > 0 ? 1 : 0,
      reductionCents,
      reductionCount: activeReductions.length,
    });
    if (expected.fullyCovered && expected.paidDate === null) {
      throw new Error(`refuse fully covered invoice without paidDate ${fin.orgId}/${fin.id}`);
    }
    await client.query(
      `UPDATE "Financials"
          SET "paidAmountCents"=$1,"writeOffCents"=$2,
              "invoiceStatus"=$3,"paidDate"=$4
        WHERE id=$5 AND "orgId"=$6`,
      [
        expected.paidAmountCents,
        expected.writeOffCents,
        expected.invoiceStatus,
        expected.paidDate,
        fin.id,
        fin.orgId,
      ],
    );

    for (const batchId of [...affectedBatchIds].sort()) {
      await client.query(
        `UPDATE "RemittanceBatch" b
            SET status = CASE
                WHEN NOT EXISTS (
                  SELECT 1 FROM "InvoicePayment" p
                   WHERE p."orgId"=b."orgId" AND p."remittanceBatchId"=b.id
                     AND p.direction=ANY($3::text[]) AND p."voidedAt" IS NULL
                ) THEN 'open'
                WHEN (
                  SELECT COALESCE(SUM(p."amountCents"),0) FROM "InvoicePayment" p
                   WHERE p."orgId"=b."orgId" AND p."remittanceBatchId"=b.id
                     AND p.direction=ANY($3::text[]) AND p."voidedAt" IS NULL
                ) = b."statedTotalCents" THEN 'balanced'
                ELSE 'discrepant'
              END,
              "updatedAt"=now()
          WHERE b.id=$1 AND b."orgId"=$2 AND b.status <> 'voided'`,
        [batchId, fin.orgId, [...RECEIPT_DIRECTIONS]],
      );
    }

    await client.query("COMMIT");
    return "changed";
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function activateCanonicalWrites(): Promise<boolean> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.acc1_reconcile','on',true)");
    const gate = await client.query<{ value: string }>(
      `SELECT value FROM "AppConfig" WHERE key=$1 FOR UPDATE`,
      [ACC1_CANONICAL_WRITES_KEY],
    );
    if (!gate.rows[0]) throw new Error("ACC-1 canonical-writes gate is missing");
    if (gate.rows[0].value === "enabled") {
      await client.query("COMMIT");
      return false;
    }
    if (gate.rows[0].value !== "disabled") {
      throw new Error(`ACC-1 canonical-writes gate has unexpected value ${gate.rows[0].value}`);
    }
    const remaining = await driftRows();
    if (remaining.length !== 0) {
      throw new Error(`refuse activation with ${remaining.length} remaining mismatches`);
    }
    const updated = await client.query(
      `UPDATE "AppConfig"
          SET value='enabled',"updatedAt"=now()
        WHERE key=$1 AND value='disabled'`,
      [ACC1_CANONICAL_WRITES_KEY],
    );
    if (updated.rowCount !== 1) throw new Error("ACC-1 canonical-writes activation CAS lost");
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  await client.connect();
  const role = await client.query<{ allowed: boolean; name: string }>(`
    SELECT (r.rolsuper OR r.rolbypassrls) AS allowed, r.rolname AS name
      FROM pg_roles r
     WHERE r.rolname = current_user
  `);
  if (!role.rows[0]?.allowed) {
    throw new Error(`ACC-1 reconciliation requires BYPASSRLS; current role=${role.rows[0]?.name ?? "unknown"}`);
  }

  const before = await driftRows();
  console.log(JSON.stringify({
    phase,
    mode: write ? activate ? "write-and-activate" : "write" : "dry-run",
    driftCount: before.length,
  }));
  for (const row of before) {
    console.log(JSON.stringify({
      orgId: row.orgId,
      financialsId: row.id,
      cachePaidCents: row.paidAmountCents,
      ledgerReceiptCents: Number(row.activeReceiptCents),
      cacheWriteOffCents: row.writeOffCents,
      ledgerReductionCents: Number(row.activeReductionCents),
      invoiceStatus: row.invoiceStatus,
      paidDatePresent: row.paidDate !== null,
      referenceDrift: row.referenceDrift,
    }));
  }
  if (!write) return;

  let changed = 0;
  for (const row of before) {
    if ((await reconcileOne(row)) === "changed") changed += 1;
  }
  const after = await driftRows();
  console.log(JSON.stringify({ phase, changed, remainingDrift: after.length }));
  if (after.length !== 0) {
    throw new Error(`ACC-1 reconciliation left ${after.length} cache/status mismatches`);
  }
  if (activate) {
    const activated = await activateCanonicalWrites();
    console.log(JSON.stringify({ phase, canonicalWrites: "enabled", activated }));
  }
}

try {
  await main();
} finally {
  await client.end().catch(() => undefined);
}
