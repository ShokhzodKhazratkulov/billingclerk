/** The real driver API and storage journey on a disposable local tenant. */
import { randomUUID } from "node:crypto";
import { test, expect, db } from "./fixtures";
import { PHOTO_ANGLES } from "@/lib/inspection-shared";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const image = { name: "synthetic-qa.png", mimeType: "image/png", buffer: png };

test.afterEach(async ({ seeded }) => {
  const where = { orgId: seeded.orgId };
  await db().inspectionToken.deleteMany({ where });
  await db().inspectionPhoto.deleteMany({ where });
  await db().inspectionDamage.deleteMany({ where });
  await db().loadInspection.deleteMany({ where });
  await db().codCollection.deleteMany({ where });
});

for (const paymentMethod of ["COD", "COP"] as const) test(`assigned driver: signed pickup → transit → signed delivery → ${paymentMethod} → completion`, async ({ isolatedContext, seeded }) => {
  test.setTimeout(90_000);
  const api = isolatedContext.request;
  const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
  const created = await api.post("/api/loads", { data: {
    customerName: "QA custody only", origin: "Dallas, TX", destination: "Austin, TX", loadNumber: `QA-CUSTODY-${paymentMethod}`,
    driverId: driver.id, paymentMethod, grossRate: 100, ...(paymentMethod === "COP" ? { collectionAmountCents: 10000 } : {}),
    vehicles: [{ rawVin: "1HGCM82633A004456", vehicleInfo: "2023 Toyota Camry QA" }],
  } });
  expect(created.status(), await created.text()).toBe(200);
  const { id: loadId } = await created.json() as { id: string };
  const vehicle = await db().vehicle.findFirstOrThrow({ where: { orgId: seeded.orgId, assignedLoadId: loadId, voidedAt: null } });
  await db().userOrganization.update({ where: { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } }, data: { role: "driver", driverId: driver.id } });
  const command = (name: string, extras: Record<string, unknown> = {}) => api.post(`/api/mobile/v1/loads/${loadId}/workflow`, { data: {
    command: name, requestId: randomUUID(), workflowCapability: "driver-workflow-v2",
    device: { id: "qa-local-custody", platform: "ios", appVersion: "qa" }, ...extras,
  } });
  const advance = async (name: string, extras: Record<string, unknown> = {}) => {
    const response = await command(name, extras);
    expect(response.status(), `${name}: ${await response.text()}`).toBe(200);
  };
  const recordCollection = async () => {
    const report = { requestId: randomUUID(), amountCents: 10000, expectedDueCents: 10000, outcome: "full", paymentInstrument: "cash", collectedOn: new Date().toISOString().slice(0, 10), collectionStage: paymentMethod === "COP" ? "Pickup" : "Delivery", note: "Synthetic QA bookkeeping; no money transferred." };
    const collected = await api.post(`/api/mobile/v1/finance/loads/${loadId}/cod-report`, { data: report });
    expect(collected.status(), await collected.text()).toBe(200);
    expect((await api.post(`/api/mobile/v1/finance/loads/${loadId}/cod-report`, { data: report })).status()).toBe(200);
  };
  // The driver cannot mutate office financial state.
  expect((await api.post("/api/payments", { data: {} })).status()).toBe(403);
  await advance("acknowledge");
  await advance("arrive-pickup");
  await advance("validate-vin", { vehicleId: vehicle.id, vin: vehicle.rawVin });
  expect((await command("confirm-pickup-inspection")).status()).toBe(409);

  let inspectionId = "";
  for (const phase of ["Pickup", "Delivery"] as const) {
    if (phase === "Delivery") {
      await advance("confirm-pickup-inspection");
      if (paymentMethod === "COP") {
        const blocked = await command("start-transit");
        expect(blocked.status(), await blocked.text()).toBe(409);
        expect((await blocked.json()).reason).toBe("cod_unresolved");
        await recordCollection();
      }
      await advance("start-transit");
      await advance("arrive-delivery");
    }
    const mint = await api.post("/api/mobile/v1/inspections", { data: { loadId, vehicleId: vehicle.id, phase } });
    expect(mint.status(), await mint.text()).toBe(200);
    const body = await mint.json() as { token: string; inspectionId: string };
    inspectionId = body.inspectionId;
    for (const angle of PHOTO_ANGLES) {
      const photo = await api.post("/api/inspect/photo", { multipart: { token: body.token, file: image, angle, clientMutationId: randomUUID() } });
      expect(photo.status(), await photo.text()).toBe(200);
    }
    const sign = await api.post("/api/inspect/sign", { multipart: {
      token: body.token, clientMutationId: randomUUID(),
      ...(phase === "Pickup" ? { consignorName: "Synthetic QA consignor", consignorSignature: image, driverSignature: image } : { consigneeName: "Synthetic QA consignee", consigneeSignature: image }),
    } });
    expect(sign.status(), await sign.text()).toBe(200);
    expect((await api.post("/api/inspect/save", { data: { token: body.token, odometer: 123 } })).status()).toBe(409);
  }
  await advance("confirm-delivery-inspection");
  if (paymentMethod === "COD") {
    const blocked = await command("complete");
    expect(blocked.status(), await blocked.text()).toBe(409);
    expect((await blocked.json()).reason).toBe("cod_unresolved");
    await recordCollection();
  }
  await advance("complete");
  expect((await db().load.findUniqueOrThrow({ where: { id: loadId } })).status).toBe("Delivered");
  const inspection = await db().loadInspection.findUniqueOrThrow({ where: { id: inspectionId }, include: { photos: true } });
  expect(inspection.pickupSignedAt).not.toBeNull();
  expect(inspection.deliverySignedAt).not.toBeNull();
  expect(inspection.photos).toHaveLength(PHOTO_ANGLES.length * 2);
  // Native completion does not grant access to the office-wide document API.
  const documentUrl = `/api/inspections/document?inspectionId=${inspectionId}`;
  expect((await api.get(documentUrl)).status()).toBe(403);
  await db().userOrganization.update({ where: { userId_orgId: { userId: seeded.userId, orgId: seeded.orgId } }, data: { role: "owner", driverId: null } });
  const document = await api.get(documentUrl);
  expect(document.status(), await document.text()).toBe(200);
  expect(await document.text()).toContain(vehicle.rawVin!);
});
