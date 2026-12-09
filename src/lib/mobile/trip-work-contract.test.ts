import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MOBILE_TRIP_WORK_STATUSES } from "./trip-work-contract";

describe("mobile Trip work contract", () => {
  it("names exactly the Trip states carried beside Direct work", () => {
    expect(MOBILE_TRIP_WORK_STATUSES).toEqual([
      "Ready",
      "Released",
      "InProgress",
      "AllDelivered",
    ]);
  });

  it("stays a zero-server-import module", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/lib/mobile/trip-work-contract.ts"),
      "utf8"
    );

    for (const forbidden of [
      "@prisma/client",
      "@/lib/db",
      "@/lib/with-org",
      "server-only",
      "node:fs",
      "node:pg",
    ]) {
      expect(source).not.toContain(`from \"${forbidden}\"`);
    }
  });
});
