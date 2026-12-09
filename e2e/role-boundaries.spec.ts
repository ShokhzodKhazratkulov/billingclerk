import { test, expect, db } from "./fixtures";

for (const role of ["owner", "admin", "dispatcher", "accountant", "driver", "readonly"] as const) {
  test(`${role} obeys payment, settings, dispatch and insurance permissions`, async ({ isolatedContext, seeded }) => {
    const api = isolatedContext.request;
    const financials = await db().financials.findFirstOrThrow({ where: { orgId: seeded.orgId } });
    const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
    await db().userOrganization.update({
      where: { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } },
      data: { role, driverId: role === "driver" ? driver.id : null },
    });
    const officeAdmin = role === "owner" || role === "admin";
    const billing = officeAdmin || role === "accountant";
    const dispatch = officeAdmin || role === "dispatcher";
    const paymentRead = await api.get(`/api/payments?financialsId=${financials.id}`);
    expect(paymentRead.status(), await paymentRead.text()).toBe(billing ? 200 : 403);
    // Allowed roles reach validation (400); denied roles stop before parsing (403).
    expect((await api.post("/api/payments", { data: {} })).status()).toBe(billing ? 400 : 403);
    expect((await api.post("/api/drivers", { data: {} })).status()).toBe(dispatch ? 400 : 403);
    expect((await api.get("/api/settings")).status()).toBe(officeAdmin ? 200 : 403);
    expect((await api.post("/api/safety/insurance", { data: {} })).status()).toBe(billing ? 400 : 403);
  });
}

test("an owner cannot read another test tenant's invoice ledger", async ({ isolatedContext, seeded }) => {
  const sharedOrgId = process.env.E2E_SEEDED_ORG_ID;
  expect(sharedOrgId).toBeTruthy();
  expect(sharedOrgId).not.toBe(seeded.orgId);
  const foreign = await db().financials.findFirstOrThrow({ where: { orgId: sharedOrgId! } });
  const read = await isolatedContext.request.get(`/api/payments?financialsId=${foreign.id}`);
  expect(read.status(), await read.text()).toBe(404);
  expect(await read.text()).not.toContain(foreign.id);
});
