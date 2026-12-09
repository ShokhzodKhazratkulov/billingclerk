/**
 * QBO Class tagging — driver + truck Classes (P2-2, financial-architecture-audit
 * §P2, Phase B). QBO Classes are a Plus-tier cost-center dimension: tagging every
 * invoice + Bill line with the driver's Class gives per-driver P&L as a native QBO
 * report, with no TMS Truck entity. Trucks ALSO enter QBO as Classes (owner
 * decision §4-2) so the accountant can tag truck expenses inside QBO — but the TMS
 * pushes tag the DRIVER Class on lines (per-driver P&L is the goal); truck Classes
 * are merely ensured to EXIST, never attached to a TMS push line.
 *
 * FAIL-SOFT CONTRACT (load-bearing): Classes require QBO Plus. On a non-Plus realm
 * or any Class-resolution fault, these helpers must NOT break the invoice/Bill push
 * that works on every tier today. So:
 *   - ensureDriverClass returns null (never throws) on ANY fault → the caller omits
 *     ClassRef and the push proceeds untagged.
 *   - ensureTruckClasses swallows per-truck faults (one bad truck can't stop the
 *     rest) and never throws to the cron.
 * Every fault is captured to Sentry so a silently-untagged realm is still visible.
 *
 * Boundary discipline (identical to bill-sync / invoice-sync): money is not in play
 * here, but the same tx rule holds — network I/O NEVER runs inside a withOrg tx.
 * Every DB access is its own SHORT withOrg tx; qboFetch() happens BETWEEN them.
 *
 * DORMANT-BY-DESIGN: callers gate isQboConfigured(); ensureDriverClass is only
 * reached from a push that already guards it, and ensureTruckClasses is called from
 * the cron after the same gate.
 */
import { qboFetch } from "@/lib/qbo/client";
import { getOrgConfig, setOrgConfig } from "@/lib/org-config";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";
import { logAction, systemActor } from "@/lib/audit";

// OrgConfig key holding the truck-number → QBO Class Id map (non-secret JSON: a
// chart-of-classes reference, not a token). Shape: { [truckNumber]: classId }.
const QBO_TRUCK_CLASS_REFS_KEY = "qbo_truck_class_refs";

// Minimal QBO response shapes (same style as bill-sync/invoice-sync).
interface QboQueryResponse<T> {
  QueryResponse: { [key: string]: T[] | number | undefined };
}
interface QboClass {
  Id: string;
  Name?: string;
}

/** QBO's query language escapes single quotes by doubling them. */
function escapeQbo(value: string): string {
  return value.replace(/'/g, "''");
}

/** Query QBO for a Class by exact Name; return its Id or null if none. */
async function findClassByName(orgId: string, name: string): Promise<string | null> {
  const query = `select * from Class where Name = '${escapeQbo(name)}'`;
  const found = await qboFetch<QboQueryResponse<QboClass>>(
    orgId,
    `/query?query=${encodeURIComponent(query)}`
  );
  const existing = found.QueryResponse?.Class as QboClass[] | undefined;
  return existing && existing.length > 0 ? existing[0].Id : null;
}

/** POST a new QBO Class with the given Name; return its Id. */
async function createClass(orgId: string, name: string): Promise<string> {
  const created = await qboFetch<{ Class: QboClass }>(orgId, `/class`, {
    method: "POST",
    body: JSON.stringify({ Name: name }),
  });
  return created.Class.Id;
}

/**
 * Ensure a QBO Class exists for this driver and return its Id — or null on ANY
 * fault (fail-soft; see the module contract). Mirrors ensureDriverVendor
 * structurally:
 *
 * Fast path: Driver.qboClassId already set → return it, NO network (durable
 * mapping, not a cache). Otherwise query QBO for a Class named after the driver
 * and ADOPT it; but if ANOTHER driver in this org already owns that classId, mint a
 * disambiguated `"<name> (<last4 of id>)"` Class instead of collapsing two people
 * onto one cost center (same F2 ownership guard as ensureDriverVendor). Else POST a
 * new Class. Persist the pointer + audit `driver.qbo_class_linked` in ONE short tx
 * AFTER the network call.
 *
 * FAIL-SOFT: a non-Plus realm returns a QBO fault on the Class query/create; we
 * captureError (scope "qbo.ensureDriverClass") and return null so the push proceeds
 * WITHOUT a ClassRef. The invoice/Bill push works on any tier today; adding Classes
 * must not break it.
 */
export async function ensureDriverClass(orgId: string, driverId: string): Promise<string | null> {
  try {
    const driver = await withOrg(orgId, (tx) =>
      tx.driver.findFirst({
        where: { id: driverId, orgId },
        select: { id: true, name: true, qboClassId: true },
      })
    );
    if (!driver) throw new Error(`Driver ${driverId} not found in org ${orgId}.`);

    // Durable mapping short-circuit: no network when we already know the Class.
    if (driver.qboClassId) return driver.qboClassId;

    const existingId = await findClassByName(orgId, driver.name);

    let classId: string;
    let adopted: boolean;
    let name = driver.name;
    if (existingId) {
      // F2 ownership guard: two drivers with the SAME name must NOT collapse onto
      // one Class — that would merge two people's P&L. If ANOTHER driver already
      // owns the matched Class, mint a disambiguated one instead of adopting.
      const otherOwner = await withOrg(orgId, (tx) =>
        tx.driver.findFirst({
          // prisma-not-ok: Driver.id is the non-nullable primary key — no NULLs to drop.
          where: { orgId, qboClassId: existingId, id: { not: driver.id } },
          select: { id: true },
        })
      );
      if (otherOwner) {
        name = `${driver.name} (${driver.id.slice(-4)})`;
        classId = await createClass(orgId, name);
        adopted = false;
      } else {
        classId = existingId;
        adopted = true;
      }
    } else {
      classId = await createClass(orgId, name);
      adopted = false;
    }

    // Persist the durable pointer + audit in ONE short tx, AFTER the network call.
    await withOrg(orgId, async (tx) => {
      await tx.driver.update({ where: { id: driver.id }, data: { qboClassId: classId } });
      await logAction(
        systemActor(orgId, "qbo-sync"),
        {
          action: "driver.qbo_class_linked",
          entityType: "Driver",
          entityId: driver.id,
          changes: { after: { qboClassId: classId, adopted, name } },
          route: "ensureDriverClass",
        },
        tx
      );
    });

    return classId;
  } catch (e) {
    // FAIL-SOFT: never break the push over a missing Class (Plus-tier feature).
    captureError(e, { scope: "qbo.ensureDriverClass", extra: { orgId, driverId } });
    return null;
  }
}

/**
 * Ensure a QBO Class named `Truck <n>` exists for every distinct truck number the
 * org's drivers run (owner decision §4-2: trucks enter QBO as Classes so the
 * accountant can tag truck expenses inside QBO). The TMS pushes do NOT tag truck
 * Classes — the driver Class owns the line (per-driver P&L is the goal); this only
 * makes the Class EXIST. The truck-number → Class-Id map lives in one OrgConfig
 * JSON row (`qbo_truck_class_refs`, non-secret), written ONCE at the end.
 *
 * FAIL-SOFT per truck: a single bad truck (query/create fault) is captured and
 * skipped so the rest still process; the whole function never throws to the cron.
 * The cached map is the skip-condition — a truck already in the map is a no-op (no
 * network), so this converges to zero work once every truck has a Class.
 */
export async function ensureTruckClasses(orgId: string): Promise<void> {
  try {
    // FLT-1 retirement (spec §6.1 row 1): the canonical link, not the
    // free-text mirror. Every ACTIVE truck actually assigned to a driver —
    // never `driver.truckNumber`, which a reader must not RESOLVE a unit
    // from (truckNumber-retired.test.ts). The map below stays keyed by the
    // unit-number STRING (unchanged shape): driverEquipmentData mirrors
    // truck.unitNumber into truckNumber for every linked driver, so the
    // strings are identical and no already-created QBO Class is orphaned.
    const trucks = await withOrg(orgId, (tx) =>
      tx.truck.findMany({
        where: { orgId, archivedAt: null, drivers: { some: {} } },
        select: { unitNumber: true },
      })
    );
    const truckNumbers = Array.from(
      new Set(trucks.map((t) => t.unitNumber).filter((t) => t.trim().length > 0))
    );
    if (truckNumbers.length === 0) return;

    // Load the existing map once; only truck numbers NOT already mapped need work.
    const raw = await getOrgConfig(orgId, QBO_TRUCK_CLASS_REFS_KEY);
    const map: Record<string, string> = parseTruckMap(raw);

    let changed = false;
    for (const truck of truckNumbers) {
      if (map[truck]) continue; // already resolved — no network
      try {
        const name = `Truck ${truck}`;
        const existingId = await findClassByName(orgId, name);
        map[truck] = existingId ?? (await createClass(orgId, name));
        changed = true;
      } catch (e) {
        // FAIL-SOFT per truck: one bad truck must not stop the rest.
        captureError(e, { scope: "qbo.ensureTruckClasses", extra: { orgId, truck } });
      }
    }

    // Single map write at the end (only when something changed), non-secret.
    if (changed) {
      await setOrgConfig(orgId, QBO_TRUCK_CLASS_REFS_KEY, JSON.stringify(map), false);
    }
  } catch (e) {
    // FAIL-SOFT: never throw to the cron; a Class fault must not stall the run.
    captureError(e, { scope: "qbo.ensureTruckClasses", extra: { orgId } });
  }
}

/** Parse the stored truck-class map defensively — a corrupt/absent value yields an
 *  empty map (we'd rather re-resolve than crash on bad JSON). */
function parseTruckMap(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    }
  } catch {
    /* corrupt JSON → treat as empty; ensureTruckClasses rebuilds the entries */
  }
  return {};
}
