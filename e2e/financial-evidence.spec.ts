import { test, expect, db } from "./fixtures";
import { readPdfText } from "@/lib/verification/read-pdf-text";
import { readFile } from "node:fs/promises";

test("zero-balance escrow closes and keeps its audited plan", async ({ isolatedContext, seeded }) => {
  const driver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: "Test Driver" } });
  const path = `/api/drivers/${driver.id}/escrow`;
  const create = await isolatedContext.request.put(path, { data: { targetCents: 1001, perSettlementCents: 1001, notes: "Synthetic zero-balance closure" } });
  expect(create.status(), await create.text()).toBe(200);
  const closed = await isolatedContext.request.patch(`${path}/status`, { data: { status: "Closed" } });
  expect(closed.status(), await closed.text()).toBe(200);
  expect((await closed.json()).account.status).toBe("Closed");
  expect(await db().auditLog.count({ where: { orgId: seeded.orgId, action: "driver.escrow.status" } })).toBe(1);
});

test("factored invoice carries the uploaded stamp and printed PDF identity without booking cash", async ({ isolatedContext, seeded }, testInfo) => {
  const api = isolatedContext.request;
  const load = await db().load.create({ data: {
    orgId: seeded.orgId, customerName: "QA Invoice Customer", loadNumber: "QA-FACTOR-PDF", origin: "Dallas, TX", destination: "Austin, TX", status: "Delivered",
    financials: { create: { orgId: seeded.orgId, grossRate: 10000, driverPay: 7000, netProfit: 3000, invoiceStatus: "Sent", invoiceNumber: "QA-PDF-001" } },
  }, include: { financials: true } });
  const factorResponse = await api.post("/api/factors", { data: { name: "QA Nonbinding Factor", remitToAddress: "QA REMIT ONLY. Do not transfer funds." } });
  expect(factorResponse.status(), await factorResponse.text()).toBe(201);
  const { factor } = await factorResponse.json() as { factor: { id: string } };
  const png = process.env.SMOKE_FACTOR_STAMP_PATH ? await readFile(process.env.SMOKE_FACTOR_STAMP_PATH)
    : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const stamp = await api.post(`/api/factors/${factor.id}/stamp`, { multipart: { file: { name: "synthetic-stamp.png", mimeType: "image/png", buffer: png } } });
  expect(stamp.status(), await stamp.text()).toBe(200);
  const assign = await api.post("/api/factors/assign", { data: { factorId: factor.id, financialsId: load.financials!.id } });
  expect(assign.status(), await assign.text()).toBe(200);
  const document = await api.get(`/api/invoices/document?loadId=${load.id}`);
  expect(document.status(), await document.text()).toBe(200);
  const body = await document.text();
  expect(body).toContain("QA Nonbinding Factor");
  expect(body).toContain(png.toString("base64"));
  const page = await isolatedContext.newPage();
  await page.goto(`/invoices/${load.id}`);
  await expect(page.getByRole("img", { name: "QA Nonbinding Factor notice of assignment stamp" })).toBeVisible();
  await testInfo.attach("factored-invoice-page", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  const pdf = await page.pdf({ printBackground: true });
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  const text = await readPdfText(pdf);
  expect(text).toContain("QA Nonbinding Factor");
  expect(text).toContain("QA-PDF-001");
  expect(text).toMatch(/100\.00/);
  await testInfo.attach("synthetic-factored-invoice", { body: pdf, contentType: "application/pdf" });
  expect(await db().invoicePayment.count({ where: { orgId: seeded.orgId, financialsId: load.financials!.id } })).toBe(0);
});
