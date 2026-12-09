/**
 * P6 Order/Vehicle live preflight — READ ONLY.
 *
 * Safety:
 * - requires an explicit one-shot P6_LIVE_PREFLIGHT=1 opt-in;
 * - uses the owner URL only for aggregate observation;
 * - uses the runtime rls_app URL once per org with app.current_org set;
 * - starts read-only transactions and executes SELECT/set_config only;
 * - prints aggregate counts/role properties, never URLs, hosts, org ids, or data.
 */
import "dotenv/config";
import pg from "pg";

if (process.env.P6_LIVE_PREFLIGHT !== "1") {
  throw new Error("Refusing P6 preflight: set P6_LIVE_PREFLIGHT=1 for this approved session.");
}

const ownerUrl = process.env.MIGRATE_DATABASE_URL;
const runtimeUrl = process.env.DATABASE_URL;
const runtimeOnly = process.env.P6_RUNTIME_ONLY === "1";
if (!runtimeUrl || (!ownerUrl && !runtimeOnly)) {
  throw new Error(
    "P6 preflight requires DATABASE_URL and, unless P6_RUNTIME_ONLY=1, MIGRATE_DATABASE_URL."
  );
}

function pool(connectionString) {
  return new pg.Pool({
    connectionString,
    application_name: "billingclerk-p6-preflight",
    max: 1,
    statement_timeout: 30_000,
  });
}

function numbers(row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : value])
  );
}

async function roleInfo(client) {
  const result = await client.query(`
    SELECT current_user AS role,
           r.rolsuper AS superuser,
           r.rolbypassrls AS bypass_rls
    FROM pg_roles r
    WHERE r.rolname = current_user
  `);
  return numbers(result.rows[0]);
}

async function coreMeasurements(client) {
  const counts = await client.query(`
    SELECT COUNT(*) AS loads,
           (SELECT COUNT(*) FROM "Financials") AS financials,
           (SELECT COUNT(*) FROM "LoadInspection") AS inspections,
           (SELECT COUNT(*) FROM "Document") AS documents,
           (SELECT COUNT(*) FROM "Order") AS orders,
           (SELECT COUNT(*) FROM "Vehicle") AS vehicles,
           (SELECT COUNT(*) FROM "OrderFinancials") AS order_financials,
           (SELECT COUNT(*) FROM "LoadCompensation") AS load_compensations
    FROM "Load"
  `);
  const vehicleCounts = await client.query(`
      SELECT "vehicleCount" AS vehicle_count, COUNT(*) AS loads
      FROM "Load"
      GROUP BY "vehicleCount"
      ORDER BY "vehicleCount"
  `);
  const vehicleRisk = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE "vehicleCount" <= 0) AS count_nonpositive,
        COUNT(*) FILTER (WHERE "vehicleCount" > 12) AS count_over_twelve,
        COUNT(*) FILTER (WHERE "vehicleCount" > 1) AS multi_vehicle_loads,
        COUNT(*) FILTER (WHERE "vehicleCount" > 1 AND NULLIF(BTRIM(vin), '') IS NOT NULL) AS multi_with_vin,
        COUNT(*) FILTER (
          WHERE "vehicleCount" > 1
            AND COALESCE(NULLIF(BTRIM("vehicleInfo"), ''), NULLIF(BTRIM(vin), ''),
                         NULLIF(BTRIM("vehicleType"), ''), NULLIF(BTRIM("vehicleColor"), ''),
                         NULLIF(BTRIM("vehicleWeight"), ''), NULLIF(BTRIM("vehicleDimensions"), ''),
                         NULLIF(BTRIM("vehicleLotNumber"), '')) IS NULL
        ) AS multi_without_any_detail,
        COUNT(*) FILTER (
          WHERE COALESCE(NULLIF(BTRIM("vehicleInfo"), ''), NULLIF(BTRIM(vin), ''),
                         NULLIF(BTRIM("vehicleType"), ''), NULLIF(BTRIM("vehicleColor"), ''),
                         NULLIF(BTRIM("vehicleWeight"), ''), NULLIF(BTRIM("vehicleDimensions"), ''),
                         NULLIF(BTRIM("vehicleLotNumber"), '')) IS NULL
        ) AS loads_without_any_detail,
        COUNT(*) FILTER (
          WHERE NULLIF(BTRIM(vin), '') IS NOT NULL
            AND UPPER(BTRIM(vin)) !~ '^[A-HJ-NPR-Z0-9]{17}$'
        ) AS invalid_or_partial_vins,
        COUNT(*) FILTER (
          WHERE "vehicleCount" > 1
            AND EXISTS (
              SELECT 1 FROM "LoadInspection" i
              WHERE i."loadId" = "Load".id AND i.status <> 'Voided'
            )
        ) AS multi_with_active_inspection
      FROM "Load"
  `);
  const moneyRisk = await client.query(`
      SELECT
        COUNT(*) FILTER (WHERE "grossRate" < 0) AS negative_gross,
        COUNT(*) FILTER (WHERE "driverPay" < 0) AS negative_driver_pay,
        COUNT(*) FILTER (WHERE "driverPay" > "grossRate") AS driver_over_gross,
        COUNT(*) FILTER (WHERE "netProfit" <> "grossRate" - "driverPay") AS nonconserving_rows
      FROM "Financials"
  `);

  return {
    counts: numbers(counts.rows[0]),
    vehicle_count_distribution: vehicleCounts.rows.map(numbers),
    vehicle_risk: numbers(vehicleRisk.rows[0]),
    money_risk: numbers(moneyRisk.rows[0]),
  };
}

async function relationshipMeasurements(client) {
  const result = await client.query(`
    SELECT
      (SELECT COUNT(*) FROM "Financials" f JOIN "Load" l ON l.id = f."loadId" WHERE f."orgId" <> l."orgId") AS financials_org_mismatch,
      (SELECT COUNT(*) FROM "LoadInspection" i JOIN "Load" l ON l.id = i."loadId" WHERE i."orgId" <> l."orgId") AS inspection_org_mismatch,
      (SELECT COUNT(*) FROM "Document" d JOIN "Load" l ON l.id = d."loadId" WHERE d."loadId" IS NOT NULL AND d."orgId" <> l."orgId") AS document_org_mismatch
  `);
  return numbers(result.rows[0]);
}

async function migrationMeasurements(client) {
  const result = await client.query(`
    SELECT COUNT(*) AS applied,
           MAX(finished_at) AS latest_finished_at
    FROM "_prisma_migrations"
    WHERE rolled_back_at IS NULL AND finished_at IS NOT NULL
  `);
  return numbers(result.rows[0]);
}

async function phase1SchemaMeasurements(client) {
  const result = await client.query(`
    SELECT
      (SELECT COUNT(*)
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('Order', 'Vehicle', 'OrderFinancials', 'LoadCompensation')
          AND c.relkind = 'r') AS new_tables,
      (SELECT COUNT(*)
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('Order', 'Vehicle', 'OrderFinancials', 'LoadCompensation')
          AND c.relforcerowsecurity) AS forced_rls_tables,
      (SELECT COUNT(*)
         FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('Order', 'Vehicle', 'OrderFinancials', 'LoadCompensation')
          AND policyname = 'tenant_isolation') AS tenant_policies,
      (SELECT COUNT(*)
         FROM pg_constraint
        WHERE conname IN (
          'Load_orgId_orderId_fkey',
          'Vehicle_orgId_orderId_fkey',
          'Vehicle_orgId_orderId_assignedLoadId_fkey',
          'Vehicle_orgId_orderId_supersededByVehicleId_fkey',
          'Order_orgId_customerId_fkey',
          'OrderFinancials_orgId_orderId_fkey',
          'LoadCompensation_orgId_orderId_fkey',
          'LoadCompensation_orgId_orderId_loadId_fkey'
        )) AS composite_tenant_fks,
      (SELECT COUNT(*)
         FROM pg_constraint
        WHERE conname IN (
          'Load_splitSequence_check',
          'Order_void_reason_check',
          'Vehicle_position_check',
          'Vehicle_normalizedVin_check',
          'Vehicle_void_reason_check',
          'Vehicle_not_self_superseded_check',
          'OrderFinancials_money_check',
          'OrderFinancials_invoiceStatus_check',
          'LoadCompensation_money_check',
          'LoadCompensation_allocationStatus_check'
        )) AS invariant_checks,
      (SELECT COUNT(*) FROM "Load" WHERE "orderId" IS NOT NULL) AS linked_legacy_loads,
      (SELECT COUNT(*)
         FROM "_prisma_migrations"
        WHERE migration_name = '20260716160000_p6_order_vehicle_phase1'
          AND rolled_back_at IS NULL
          AND finished_at IS NOT NULL) AS phase1_migration_applied
  `);
  return numbers(result.rows[0]);
}

function addRecord(target, source) {
  for (const [key, value] of Object.entries(source)) target[key] = (target[key] ?? 0) + value;
}

async function perOrgMeasurements(client, orgIds) {
  const aggregate = {
    counts: { loads: 0, financials: 0, inspections: 0, documents: 0, orgs: orgIds.length },
    vehicle_count_distribution: [],
    vehicle_risk: {},
    money_risk: {},
  };
  const distribution = new Map();

  for (const orgId of orgIds) {
    await client.query("BEGIN READ ONLY");
    try {
      await client.query("SELECT set_config('app.current_org', $1, true)", [orgId]);
      const measured = await coreMeasurements(client);
      addRecord(aggregate.counts, measured.counts);
      addRecord(aggregate.vehicle_risk, measured.vehicle_risk);
      addRecord(aggregate.money_risk, measured.money_risk);
      for (const row of measured.vehicle_count_distribution) {
        distribution.set(row.vehicle_count, (distribution.get(row.vehicle_count) ?? 0) + row.loads);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
  aggregate.vehicle_count_distribution = [...distribution.entries()]
    .sort(([left], [right]) => left - right)
    .map(([vehicle_count, loads]) => ({ vehicle_count, loads }));
  return aggregate;
}

const runtimePool = pool(runtimeUrl);
if (runtimeOnly && !ownerUrl) {
  const runtime = await runtimePool.connect();
  try {
    const runtimeRole = await roleInfo(runtime);
    const schema = await runtime.query(`
      SELECT COUNT(*) AS matched
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name, column_name) IN (
          ('Load', 'orgId'), ('Load', 'vehicleCount'), ('Load', 'vin'),
          ('Financials', 'loadId'), ('LoadInspection', 'loadId')
        )
    `);
    if (Number(schema.rows[0].matched) !== 5) {
      throw new Error("Runtime database schema does not match BillingClerk P6 prerequisites.");
    }
    const orgResult = await runtime.query(`SELECT id FROM "Organization" ORDER BY id`);
    const measurements = await perOrgMeasurements(runtime, orgResult.rows.map((row) => row.id));
    const migrations = await migrationMeasurements(runtime);
    console.log(JSON.stringify({
      roles: { runtime: runtimeRole },
      ...measurements,
      relationship_risk: "requires owner-role preflight before DDL",
      migrations,
      runtime_only: true,
    }, null, 2));
    if (runtimeRole.bypass_rls || orgResult.rows.length === 0) process.exitCode = 2;
  } finally {
    runtime.release();
    await runtimePool.end();
  }
} else {
  const ownerPool = pool(ownerUrl);
  try {
    const owner = await ownerPool.connect();
    const runtime = await runtimePool.connect();
    try {
      await owner.query("BEGIN READ ONLY");
      const ownerRole = await roleInfo(owner);
      const core = await coreMeasurements(owner);
      const orgResult = await owner.query(`SELECT id FROM "Organization" ORDER BY id`);
      const relationshipRisk = await relationshipMeasurements(owner);
      const migrations = await migrationMeasurements(owner);
      const phase1Schema = await phase1SchemaMeasurements(owner);
      await owner.query("COMMIT");

      const runtimeRole = await roleInfo(runtime);
      const rlsMeasurements = await perOrgMeasurements(runtime, orgResult.rows.map((row) => row.id));
      const ownerCounts = { ...core.counts, orgs: orgResult.rows.length };
      const rlsTotalsMatchOwner = Object.keys(core.counts)
        .every((key) => rlsMeasurements.counts[key] === core.counts[key]);

      console.log(JSON.stringify({
        roles: { owner: ownerRole, runtime: runtimeRole },
        ...core,
        counts: ownerCounts,
        relationship_risk: relationshipRisk,
        migrations,
        phase1_schema: phase1Schema,
        rls_per_org_totals: rlsMeasurements.counts,
        rls_totals_match_owner: rlsTotalsMatchOwner,
      }, null, 2));

      if (!ownerRole.bypass_rls || runtimeRole.bypass_rls || !rlsTotalsMatchOwner) {
        process.exitCode = 2;
      }
    } finally {
      owner.release();
      runtime.release();
    }
  } finally {
    await ownerPool.end();
    await runtimePool.end();
  }
}
