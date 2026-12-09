/** P6 temporary compatibility-trigger smoke. All fixtures roll back. */
import "dotenv/config";
import pg from "pg";

if (process.env.P6_TRIGGER_SMOKE !== "1") {
  throw new Error("Refusing P6 trigger smoke without P6_TRIGGER_SMOKE=1.");
}
const connectionString = process.env.MIGRATE_DATABASE_URL;
if (!connectionString) throw new Error("P6 trigger smoke requires MIGRATE_DATABASE_URL.");

const run = `p6smoke_${Date.now()}`;
const orgId = `${run}_org`;
const loadId = `${run}_load`;
const financialsId = `${run}_fin`;
const orderId = `p6o_${loadId}`;
const client = new pg.Client({ connectionString, application_name: "billingclerk-p6-trigger-smoke" });

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

await client.connect();
try {
  await client.query("BEGIN");
  await client.query(
    `INSERT INTO "Organization" (id, name, "updatedAt") VALUES ($1, 'P6 smoke', now())`,
    [orgId]
  );
  await client.query(
    `INSERT INTO "Load" (
       id, "orgId", origin, destination, "customerName", "vehicleCount",
       "vehicleInfo", vin, "updatedAt"
     ) VALUES ($1, $2, 'Dallas', 'Phoenix', 'P6 Broker', 3,
               '2024 Honda Accord', ' 1hgcm82633a004352 ', now())`,
    [loadId, orgId]
  );
  await client.query(
    `INSERT INTO "Financials" (
       id, "orgId", "loadId", "grossRate", "driverPay", "netProfit"
     ) VALUES ($1, $2, $3, 10000, 7000, 3000)`,
    [financialsId, orgId, loadId]
  );
  // Force every deferred allocation constraint now so this rollback-only smoke
  // proves the same state COMMIT would validate during a rolling deployment.
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");

  const mirrored = await client.query(
    `SELECT
       (SELECT "orderId" FROM "Load" WHERE id = $1) AS order_id,
       (SELECT COUNT(*)::int FROM "Order" WHERE id = $2 AND "orgId" = $3) AS orders,
       (SELECT COUNT(*)::int FROM "Vehicle" WHERE "orderId" = $2 AND "voidedAt" IS NULL) AS vehicles,
       (SELECT COUNT(*)::int FROM "Vehicle" WHERE "orderId" = $2 AND position > 1
          AND source = 'legacy-count-placeholder' AND "needsReview") AS placeholders,
       (SELECT "normalizedVin" FROM "Vehicle" WHERE "orderId" = $2 AND position = 1) AS normalized_vin,
       (SELECT "grossRate" FROM "OrderFinancials" WHERE "orderId" = $2) AS order_gross,
       (SELECT "netProfitCents" FROM "LoadCompensation" WHERE "loadId" = $1) AS compensation_net,
       (SELECT "allocationStatus" FROM "LoadCompensation" WHERE "loadId" = $1) AS allocation_status`,
    [loadId, orderId, orgId]
  );
  const row = mirrored.rows[0];
  assert(row.order_id === orderId, "legacy Load was not linked to its deterministic Order");
  assert(row.orders === 1 && row.vehicles === 3 && row.placeholders === 2, "vehicle mirror mismatch");
  assert(row.normalized_vin === "1HGCM82633A004352", "VIN normalization mismatch");
  assert(row.order_gross === 10000 && row.compensation_net === 3000, "money mirror mismatch");
  assert(row.allocation_status === "Confirmed", "compatibility compensation was not confirmed");

  await client.query(
    `UPDATE "Financials"
     SET "grossRate" = 12000, "driverPay" = 7000, "netProfit" = 5000
     WHERE id = $1`,
    [financialsId]
  );
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
  await client.query("SET CONSTRAINTS ALL DEFERRED");
  const updatedMoney = await client.query(
    `SELECT ofn."grossRate", lc."netProfitCents"
     FROM "OrderFinancials" ofn
     JOIN "LoadCompensation" lc ON lc."orderId" = ofn."orderId"
     WHERE ofn."orderId" = $1`,
    [orderId]
  );
  assert(
    updatedMoney.rows[0]?.grossRate === 12000 && updatedMoney.rows[0]?.netProfitCents === 5000,
    "independent Financials update did not mirror"
  );

  await client.query("SAVEPOINT reject_direct_financial_delete");
  let deleteRejected = false;
  try {
    await client.query(`DELETE FROM "Financials" WHERE id = $1`, [financialsId]);
  } catch {
    deleteRejected = true;
    await client.query("ROLLBACK TO SAVEPOINT reject_direct_financial_delete");
  }
  assert(deleteRejected, "direct Financials deletion was not rejected");

  // Same dependency order as deleteDraftLegacyLoadTx after its evidence checks.
  await client.query(`DELETE FROM "Vehicle" WHERE "orgId" = $1 AND "orderId" = $2`, [orgId, orderId]);
  await client.query(`DELETE FROM "LoadCompensation" WHERE "orgId" = $1 AND "orderId" = $2`, [orgId, orderId]);
  await client.query(`DELETE FROM "OrderFinancials" WHERE "orgId" = $1 AND "orderId" = $2`, [orgId, orderId]);
  await client.query(`DELETE FROM "Load" WHERE id = $1 AND "orgId" = $2`, [loadId, orgId]);
  await client.query(`DELETE FROM "Order" WHERE id = $1 AND "orgId" = $2`, [orderId, orgId]);

  await client.query("ROLLBACK");
  console.log(JSON.stringify({
    legacy_create_mirrored: true,
    three_car_shape: { vehicles: 3, placeholders: 2 },
    independent_money_update_mirrored: true,
    direct_financial_delete_rejected: true,
    governed_cleanup_succeeded: true,
    rolled_back: true,
  }, null, 2));
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
