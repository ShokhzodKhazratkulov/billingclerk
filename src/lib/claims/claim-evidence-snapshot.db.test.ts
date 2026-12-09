import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { insertClaimLinkRow, insertClaimRow, seedClaimEvidenceFixture, teardownClaimEvidenceFixture, type ClaimEvidenceFixtureIds } from "./claim-db-fixtures";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { withOrg } from "@/lib/with-org";
import { readClaim } from "./claim-read";
import { readClaimPacket } from "./claim-packet-read";

/**
 * §8.18 — C-30. Link mark D (code MD, phase Delivery); raw UPDATE the mark
 * to code 'S', phase 'Pickup'; readClaim() still reports the link as
 * { phase: "Delivery", damageCodeSnapshot: "MD" } and the packet VM labels
 * it from the SNAPSHOT with the live code beside it. Falsify: make readClaim
 * project damage.code instead of damageCodeSnapshot → red.
 */
const URL = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const RUN = `snap_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe.skipIf(!URL)("claim evidence snapshot survives a mark edit (C-30)", () => {
  let owner: pg.Client;
  let ids: ClaimEvidenceFixtureIds;
  const claimId = `${RUN}_claim`;
  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedClaimEvidenceFixture(owner, RUN);
    await insertClaimRow(owner, ids, { id: claimId, claimNumber: "CLM-202608-0001" });
    await insertClaimLinkRow(owner, ids.org, { id: `${RUN}_link`, claimId, damageId: ids.deliveryMark, vehicleId: ids.vehicle, phase: "Delivery", damageCodeSnapshot: "MD" });
    await owner.query(`UPDATE "InspectionDamage" SET code = 'S', phase = 'Pickup' WHERE id = $1`, [ids.deliveryMark]);
  });
  afterAll(async () => {
    await teardownClaimEvidenceFixture(owner, [ids.org]);
    await owner.end();
  });

  it("readClaim projects the filed-on snapshot, with the live mark beside it", async () => {
    const read = await withOrg(ids.org, (tx) => readClaim(tx, ids.org, claimId));
    expect(read).not.toBeNull();
    expect(read!.links).toHaveLength(1);
    expect(read!.links[0]).toMatchObject({ phase: "Delivery", damageCodeSnapshot: "MD", damage: { code: "S", phase: "Pickup" } });
  });

  it("the packet VM carries the snapshot as the filed-on fact (drift visible, never restated)", async () => {
    const packet = await readClaimPacket(ids.org, claimId);
    expect(packet.status).toBe("ok");
    if (packet.status !== "ok") return;
    expect(packet.vm.links[0]).toMatchObject({ phase: "Delivery", damageCodeSnapshot: "MD" });
    expect(packet.vm.evidence?.damages.find((d) => d.id === ids.deliveryMark)).toMatchObject({ code: "S", phase: "Pickup" });
    expect(packet.vm.frameArt?.png.left?.startsWith("data:image/png;base64,")).toBe(true);
  });
});
