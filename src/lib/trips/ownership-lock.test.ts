import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..", "..", "..");

function source(path: string): string {
  return readFileSync(join(root, path), "utf8");
}

function expectBefore(text: string, first: string, second: string): void {
  const firstIndex = text.indexOf(first);
  const secondIndex = text.indexOf(second);
  expect(firstIndex, `${first} is missing`).toBeGreaterThanOrEqual(0);
  expect(secondIndex, `${second} is missing`).toBeGreaterThanOrEqual(0);
  expect(firstIndex, `${first} must precede ${second}`).toBeLessThan(secondIndex);
}

describe("Trip execution-owner lock protocol", () => {
  it("locks a generated Load id before every create-path database read", () => {
    const text = source("src/lib/loads/create.ts");
    const callback = text.slice(text.indexOf("const newLoad = await withOrg"));
    expectBefore(callback, "await takeLoadOwnerLock(", "await readActiveTripOwner(");
    expectBefore(callback, "await readActiveTripOwner(", "await lockLoadDriverRowsTx(");
    expectBefore(callback, "await takeLoadOwnerLock(", "await tx.load.create(");
  });

  it("locks and re-reads Trip ownership before load update locking or writes", () => {
    const text = source("src/app/api/loads/route.ts");
    const callback = text.slice(text.indexOf("const updatedLoad = await withOrg"));
    expectBefore(callback, "await takeLoadOwnerLock(", "await readActiveTripOwner(");
    expectBefore(callback, "await readActiveTripOwner(", "await lockBoardMoveRows(");
    expectBefore(callback, "await readActiveTripOwner(", "await tx.load.update(");
  });

  it("takes the shared load key before the trip/request locks for membership", () => {
    const text = source("src/lib/trips/membership.ts");
    for (const functionName of ["addLoadToTrip", "removeLoadFromTrip"]) {
      const start = text.indexOf(`function ${functionName}`);
      const next = text.indexOf("export async function", start + 1);
      const body = text.slice(start, next < 0 ? undefined : next);
      expectBefore(body, "await takeLoadOwnerLock(", "await beginTripCommand(");
    }
  });

  it("locks and re-reads ownership before non-web direct assignment row locks", () => {
    const text = source("src/lib/loads/assign-driver.ts");
    expectBefore(text, "await takeLoadOwnerLock(", "await readActiveTripOwner(");
    expectBefore(text, "await readActiveTripOwner(", "await lockDriversThenOrderLoadTx(");
    expectBefore(text, "await readActiveTripOwner(", "await tx.load.update(");
  });

  it("locks every selected load owner before driver/resource validation in the builder", () => {
    const text = source("src/lib/trips/builder.ts");
    expectBefore(text, "await takeLoadOwnerLock(", "await validateTripResources(");
    expectBefore(text, "await validateTripResources(", "await lockOrderThenLoadTx(");
    expectBefore(text, "await lockOrderThenLoadTx(", "await tx.trip.create(");
  });

  it("takes Driver and fleet locks before the Trip lock on reassignment", () => {
    const text = source("src/lib/trips/assignment.ts");
    expectBefore(text, "await lockLoadDriverRowsTx(", "await beginTripCommand(");
    expectBefore(text, "await lockFleetAssetSelectionsForAssignment(", "await beginTripCommand(");
    expect(text).toContain("locksAlreadyHeld: true");
  });

  it("keeps release on the global load-owner → Driver → fleet → Order/Load → Trip order", () => {
    const text = source("src/lib/trips/release.ts");
    expectBefore(text, "await takeLoadOwnerLock(", "await lockLoadDriverRowsTx(");
    expectBefore(text, "await lockLoadDriverRowsTx(", "await lockFleetAssetSelectionsForAssignment(");
    expectBefore(text, "await lockFleetAssetSelectionsForAssignment(", "await lockOrdersThenLoadsTx(");
    expectBefore(text, "await lockOrdersThenLoadsTx(", "await beginTripCommand(");
  });

  it.each(["start", "deliver"])("keeps TMA %s on the load-owner → Driver → PTI settings prefix", (action) => {
    const text = source(`src/app/api/tma/${action}/route.ts`);
    expectBefore(text, "await takeLoadOwnerLock(", "const assignment = await tx.load.findFirst(");
    expectBefore(text, "await takeLoadOwnerLock(", "await lockLoadDriverRowsTx(");
    const policyCall = action === "start" ? "await getPtiTransitionGate(" : "await recordPtiDirectDelivery(";
    expectBefore(text, "await lockLoadDriverRowsTx(", policyCall);
  });

  it("takes every discovered load-owner lock before cancellation claims the Trip", () => {
    const text = source("src/lib/trips/cancel.ts");
    expectBefore(text, "await takeLoadOwnerLock(", "await beginTripCommand(");
  });

  it("locks Driver and the target Order/Load before execution claims the Trip", () => {
    const text = source("src/lib/trips/execute.ts");
    expectBefore(text, "await lockLoadDriverRowsTx(", "await lockOrdersThenLoadsTx(");
    expectBefore(text, "await lockOrdersThenLoadsTx(", "await beginTripCommand(");
  });

  it("serializes exception creation with closeout before the Trip claim", () => {
    const complete = source("src/lib/trips/complete.ts");
    expectBefore(complete, "await takeTripLoadCloseoutLocks(", "await beginTripCommand(");
    const exceptions = source("src/lib/mobile/operations-state.ts");
    const create = exceptions.slice(exceptions.indexOf("function createOperationsException"));
    expectBefore(create, "await takeTripLoadCloseoutLocks(", "await tx.loadException.create(");
  });
});
