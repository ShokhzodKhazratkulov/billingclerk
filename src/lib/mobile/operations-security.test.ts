import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const notifications = readFileSync(
  "src/lib/mobile/operations-notifications.ts",
  "utf8"
);
const deviceRegistration = readFileSync(
  "src/lib/mobile/mobile-device.ts",
  "utf8"
);
const operationsState = readFileSync(
  "src/lib/mobile/operations-state.ts",
  "utf8"
);

describe("mobile operations security and concurrency contract", () => {
  it("re-authorizes notification recipients against active tenant membership", () => {
    expect(notifications).toContain("memberships:");
    expect(notifications).toContain('status: "active"');
    expect(notifications).toContain('role: "driver"');
    expect(notifications).toContain('["owner", "admin", "dispatcher"]');
  });

  it("serializes installation and global token ownership before upserting devices", () => {
    const registration = deviceRegistration.indexOf(
      "export async function registerMobileDevice"
    );
    const lock = deviceRegistration.indexOf(
      "await takeAdvisoryXactLock(tx,",
      registration
    );
    const transfer = deviceRegistration.indexOf(
      "await transferExpoPushToken",
      registration
    );
    const upsert = deviceRegistration.indexOf(
      "mobileDevice.upsert",
      registration
    );
    expect(lock).toBeGreaterThan(registration);
    expect(transfer).toBeGreaterThan(lock);
    expect(upsert).toBeGreaterThan(transfer);
  });

  it("locks an exception before evaluating acknowledgement or resolution", () => {
    const updateFunction = operationsState.indexOf(
      "export async function updateOperationsException"
    );
    const rowLock = operationsState.indexOf("FOR UPDATE", updateFunction);
    const currentStateRead = operationsState.indexOf(
      "loadException.findFirst",
      updateFunction
    );
    expect(rowLock).toBeGreaterThan(updateFunction);
    expect(currentStateRead).toBeGreaterThan(rowLock);
  });
});
