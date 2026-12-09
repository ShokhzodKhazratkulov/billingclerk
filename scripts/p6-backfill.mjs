/**
 * P6 one-to-one compatibility backfill.
 *
 * Requires the temporary compatibility triggers to be installed first. The
 * transaction takes write-conflicting locks on Load + Financials, so old/new
 * application writers wait while parent links and money mirrors converge.
 * Re-running is a measured no-op when no drift exists.
 */
import "dotenv/config";
import pg from "pg";

if (process.env.P6_BACKFILL !== "1") {
  throw new Error("Refusing P6 backfill: set P6_BACKFILL=1 for the approved session.");
}

const connectionString = process.env.MIGRATE_DATABASE_URL;
if (!connectionString) throw new Error("P6 backfill requires MIGRATE_DATABASE_URL.");

const client = new pg.Client({
  connectionString,
  application_name: "billingclerk-p6-backfill",
  statement_timeout: 120_000,
  lock_timeout: 30_000,
});

function numeric(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value,
    ])
  );
}

await client.connect();
try {
  await client.query("BEGIN");
  const role = await client.query(`
    SELECT current_user AS role, r.rolbypassrls AS bypass_rls
    FROM pg_roles r
    WHERE r.rolname = current_user
  `);
  if (!role.rows[0]?.bypass_rls) throw new Error("P6 backfill requires the BYPASSRLS migration role.");

  await client.query(`SELECT pg_advisory_xact_lock(hashtext('billingclerk:p6-backfill'))`);
  await client.query(`LOCK TABLE public."Load", public."Financials" IN SHARE ROW EXCLUSIVE MODE`);

  const triggerCoverage = await client.query(`
    SELECT COUNT(*) AS triggers
    FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgname IN (
        'p6_mirror_legacy_load_insert_before',
        'p6_mirror_legacy_load_update_before',
        'p6_mirror_legacy_vehicles_insert_after',
        'p6_mirror_legacy_vehicles_update_after',
        'p6_mirror_legacy_financials_after',
        'p6_reject_unmirrored_financial_delete_before'
      )
  `);
  if (Number(triggerCoverage.rows[0].triggers) !== 6) {
    throw new Error("P6 compatibility triggers are incomplete; refusing backfill.");
  }

  const blockers = await client.query(`
    SELECT
      COUNT(*) FILTER (WHERE "vehicleCount" < 1 OR "vehicleCount" > 12) AS invalid_vehicle_counts,
      (SELECT COUNT(*) FROM "Financials" f JOIN "Load" l ON l.id = f."loadId"
        WHERE f."orgId" <> l."orgId") AS financial_org_mismatches,
      (SELECT COUNT(*) FROM "Financials"
        WHERE "grossRate" < 0 OR "driverPay" < 0 OR "netProfit" < 0
           OR "netProfit" <> "grossRate" - "driverPay") AS invalid_money
    FROM "Load"
  `);
  const blockerCounts = numeric(blockers.rows[0]);
  if (Object.values(blockerCounts).some((value) => value !== 0)) {
    throw new Error(`P6 backfill blockers present: ${JSON.stringify(blockerCounts)}`);
  }

  // Updating the nullable compatibility key invokes the canonical Load/Vehicle
  // bridge. The trigger replaces NULL with the deterministic Order ID.
  const loads = await client.query(`
    UPDATE public."Load"
    SET "orderId" = "orderId"
    WHERE "orderId" IS NULL
  `);

  // Financials has no updatedAt column. A no-value-change update fires the
  // Financials mirror only for missing/drifted rows selected below.
  const financials = await client.query(`
    UPDATE public."Financials" f
    SET "qboAttempts" = f."qboAttempts"
    FROM public."Load" l
    WHERE l.id = f."loadId"
      AND l."orgId" = f."orgId"
      AND l."orderId" = public.p6_legacy_order_id(l.id)
      AND (
        NOT EXISTS (
          SELECT 1 FROM public."OrderFinancials" ofn
          WHERE ofn."orgId" = f."orgId" AND ofn."orderId" = l."orderId"
            AND ROW(
              ofn."grossRate", ofn."paidAmountCents", ofn."invoiceStatus", ofn."dueDate",
              ofn."invoiceNumber", ofn."invoicedAt", ofn."sentAt", ofn."paidDate",
              ofn."paymentReference", ofn."qboDocId", ofn."qboStatus", ofn."qboSyncedAt",
              ofn."qboLastError", ofn."qboAttempts", ofn."qboNextAttemptAt"
            ) IS NOT DISTINCT FROM ROW(
              f."grossRate", f."paidAmountCents", f."invoiceStatus", f."dueDate",
              f."invoiceNumber", f."invoicedAt", f."sentAt", f."paidDate",
              f."paymentReference", f."qboDocId", f."qboStatus", f."qboSyncedAt",
              f."qboLastError", f."qboAttempts", f."qboNextAttemptAt"
            )
        )
        OR NOT EXISTS (
          SELECT 1 FROM public."LoadCompensation" lc
          WHERE lc."orgId" = f."orgId" AND lc."orderId" = l."orderId"
            AND lc."loadId" = l.id AND lc."allocationStatus" = 'Draft'
            AND ROW(lc."allocatedGrossCents", lc."driverPayCents", lc."netProfitCents")
                IS NOT DISTINCT FROM ROW(f."grossRate", f."driverPay", f."netProfit")
        )
      )
  `);

  // DRIFT CENSUS — what a green (all-zero) result actually proves.
  //
  // This census proves ONLY that "the bridge ran": every Load links to its
  // deterministic Order, has the right Vehicle COUNT, its position-1 Vehicle
  // mirrors the flat fields, and its money mirrored to OrderFinancials +
  // LoadCompensation. It does NOT prove multi-car IDENTITY was recovered.
  // Positions >1 on a legacy multi-car Load are 'legacy-count-placeholder' rows
  // that carry NO vehicle identity (needsReview=true, all detail columns NULL) —
  // placeholder_drift below asserts they STAY empty placeholders, not that the
  // real per-car VIN/detail was backfilled. That data does not exist in the flat
  // Load and cannot be conjured here (known limitation D-2026-0716-1). A green
  // backfill must therefore never be read as "identity recovered" — only as
  // "the compatibility projection is consistent with the flat source."
  const drift = await client.query(`
    SELECT
      (SELECT COUNT(*) FROM "Load" l
        WHERE l."orderId" IS DISTINCT FROM public.p6_legacy_order_id(l.id)) AS unlinked_loads,
      (SELECT COUNT(*) FROM "Load" l
        WHERE NOT EXISTS (
          SELECT 1 FROM "Order" o
          WHERE o."orgId" = l."orgId" AND o.id = l."orderId"
        )) AS missing_orders,
      (SELECT COUNT(*) FROM "Load" l
        WHERE (SELECT COUNT(*) FROM "Vehicle" v
               WHERE v."orgId" = l."orgId" AND v."orderId" = l."orderId"
                 AND v."assignedLoadId" = l.id AND v."voidedAt" IS NULL) <> l."vehicleCount") AS vehicle_count_drift,
      (SELECT COUNT(*) FROM "Load" l
        WHERE NOT EXISTS (
          SELECT 1 FROM "Vehicle" v
          WHERE v."orgId" = l."orgId" AND v."orderId" = l."orderId"
            AND v.position = 1 AND v."voidedAt" IS NULL
            AND v."vehicleInfo" IS NOT DISTINCT FROM l."vehicleInfo"
            AND v."rawVin" IS NOT DISTINCT FROM l.vin
            AND v."vehicleType" IS NOT DISTINCT FROM l."vehicleType"
            AND v."vehicleColor" IS NOT DISTINCT FROM l."vehicleColor"
            AND v."vehicleWeight" IS NOT DISTINCT FROM l."vehicleWeight"
            AND v."vehicleDimensions" IS NOT DISTINCT FROM l."vehicleDimensions"
            AND v."vehicleLotNumber" IS NOT DISTINCT FROM l."vehicleLotNumber"
        )) AS position_one_drift,
      (SELECT COUNT(*) FROM "Vehicle" v
        WHERE v.position > 1 AND v."voidedAt" IS NULL
          AND (v.source <> 'legacy-count-placeholder' OR NOT v."needsReview"
            OR COALESCE(NULLIF(BTRIM(v."vehicleInfo"), ''), NULLIF(BTRIM(v."rawVin"), ''),
                        NULLIF(BTRIM(v."vehicleType"), ''), NULLIF(BTRIM(v."vehicleColor"), ''),
                        NULLIF(BTRIM(v."vehicleWeight"), ''), NULLIF(BTRIM(v."vehicleDimensions"), ''),
                        NULLIF(BTRIM(v."vehicleLotNumber"), '')) IS NOT NULL)) AS placeholder_drift,
      (SELECT COUNT(*) FROM "Financials" f JOIN "Load" l ON l.id = f."loadId"
        WHERE NOT EXISTS (
          SELECT 1 FROM "OrderFinancials" ofn
          WHERE ofn."orgId" = f."orgId" AND ofn."orderId" = l."orderId"
            AND ROW(ofn."grossRate", ofn."paidAmountCents", ofn."invoiceStatus", ofn."dueDate",
                    ofn."invoiceNumber", ofn."invoicedAt", ofn."sentAt", ofn."paidDate",
                    ofn."paymentReference", ofn."qboDocId", ofn."qboStatus", ofn."qboSyncedAt",
                    ofn."qboLastError", ofn."qboAttempts", ofn."qboNextAttemptAt")
                IS NOT DISTINCT FROM
                ROW(f."grossRate", f."paidAmountCents", f."invoiceStatus", f."dueDate",
                    f."invoiceNumber", f."invoicedAt", f."sentAt", f."paidDate",
                    f."paymentReference", f."qboDocId", f."qboStatus", f."qboSyncedAt",
                    f."qboLastError", f."qboAttempts", f."qboNextAttemptAt")
        )) AS order_money_drift,
      (SELECT COUNT(*) FROM "Financials" f JOIN "Load" l ON l.id = f."loadId"
        WHERE NOT EXISTS (
          SELECT 1 FROM "LoadCompensation" lc
          WHERE lc."orgId" = f."orgId" AND lc."orderId" = l."orderId" AND lc."loadId" = l.id
            AND lc."allocationStatus" = 'Draft'
            AND ROW(lc."allocatedGrossCents", lc."driverPayCents", lc."netProfitCents")
                IS NOT DISTINCT FROM ROW(f."grossRate", f."driverPay", f."netProfit")
        )) AS compensation_drift
  `);
  const driftCounts = numeric(drift.rows[0]);
  if (Object.values(driftCounts).some((value) => value !== 0)) {
    throw new Error(`P6 backfill drift remains: ${JSON.stringify(driftCounts)}`);
  }

  const audit = await client.query(`
    INSERT INTO public."AuditLog" (
      id, "orgId", action, "entityType", "entityId", changes, route
    )
    SELECT
      'p6audit_backfill_' || o.id,
      o.id,
      'p6.compat.backfill',
      'Organization',
      o.id,
      jsonb_build_object('loadsLinked', COUNT(l.id), 'reason', 'P6 one-to-one compatibility catch-up')::text,
      'scripts/p6-backfill.mjs'
    FROM public."Organization" o
    LEFT JOIN public."Load" l ON l."orgId" = o.id
    GROUP BY o.id
    ON CONFLICT (id) DO NOTHING
  `);

  const totals = await client.query(`
    SELECT
      (SELECT COUNT(*) FROM "Load") AS loads,
      (SELECT COUNT(*) FROM "Order") AS orders,
      (SELECT COUNT(*) FROM "Vehicle" WHERE "voidedAt" IS NULL) AS active_vehicles,
      (SELECT COUNT(*) FROM "OrderFinancials") AS order_financials,
      (SELECT COUNT(*) FROM "LoadCompensation") AS load_compensations
  `);

  await client.query("COMMIT");
  console.log(JSON.stringify({
    role: { name: role.rows[0].role, bypass_rls: role.rows[0].bypass_rls },
    touched: { loads: loads.rowCount, financials: financials.rowCount, audits: audit.rowCount },
    drift: driftCounts,
    totals: numeric(totals.rows[0]),
  }, null, 2));
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
