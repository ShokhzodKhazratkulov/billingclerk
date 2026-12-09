/**
 * Customer/Broker API (P2).
 *  - GET  /api/customers        → list customers (master records)
 *  - GET  /api/customers?ar=1   → AR-by-customer rollup (owed / past-due per broker)
 *  - POST /api/customers        → create a customer
 *  - PATCH /api/customers       → update contact / email / terms / block status
 *
 * Customer + AuditLog are RLS-governed → all DB work in one withOrg(org.orgId) tx.
 * Mirrors the drivers route's auth + withOrg + audit pattern.
 */
import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireOrgSession } from "@/lib/require-auth";
import { requireRole } from "@/lib/require-role";
import { parseOr400, customerCreateSchema, customerUpdateSchema } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { customerARRollup } from "@/lib/customer";
import { captureError } from "@/lib/observe";
import { isFkViolation, isUniqueViolation } from "@/lib/prisma-errors";
import {
  INVOICE_DEFAULT_REQUIRED_DOCS_KEY,
  parseDefaultRequiredInvoiceDocs,
} from "@/lib/invoice-gate";

export async function GET(request: NextRequest) {
  const org = await requireOrgSession();
  if (org instanceof NextResponse) return org;
  try {
    const { searchParams } = new URL(request.url);
    const ar = searchParams.get("ar");
    const result = await withOrg(org.orgId, async (tx) => {
      if (ar) return customerARRollup(org.orgId, tx);
      return tx.customer.findMany({ where: { orgId: org.orgId }, orderBy: { name: "asc" } });
    });
    return NextResponse.json(result);
  } catch (error) {
    captureError(error, { scope: "api.customers.GET" });
    return NextResponse.json({ error: "Failed to fetch customers" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const data = parseOr400(customerCreateSchema, await request.json());
    if (data instanceof NextResponse) return data;
    const customer = await withOrg(org.orgId, async (tx) => {
      const defaultDocs = data.requiredInvoiceDocs ?? parseDefaultRequiredInvoiceDocs(
        (await tx.orgConfig.findUnique({
          where: { orgId_key: { orgId: org.orgId, key: INVOICE_DEFAULT_REQUIRED_DOCS_KEY } },
          select: { value: true },
        }))?.value
      );
      const created = await tx.customer.create({
        data: {
          orgId: org.orgId,
          name: data.name,
          contactName: data.contactName ?? null,
          email: data.email || null,
          // Provenance (Phase 1a delivery gap): a human typed this email into the
          // Contact Book, so it's trusted for invoice auto-send — stamp "manual".
          // Only when there's an actual address (a blank email leaves source null,
          // which reads as trusted too, but keeps the row honest). This is the
          // owner-confirm flow that clears the "parsed"/unverified auto-send gate.
          emailSource: data.email ? "manual" : null,
          phone: data.phone ?? null,
          mcNumber: data.mcNumber ?? null,
          // AR-agent substrate: default terms to "Net 30" when the form omits them,
          // so the AR agent's per-broker due-date math has an explicit value rather
          // than an ambiguous null (matches resolveCustomerId's create default).
          paymentTerms: data.paymentTerms ?? "Net 30",
          // P0-2: factoring/QuickPay fee % (0–100, not money). undefined → null.
          quickPayFeePercent: data.quickPayFeePercent ?? null,
          // ACC-10 is already validated integer cents at the API edge. NULL is
          // no configured limit; zero is a deliberate no-new-credit ceiling.
          creditLimitCents: data.creditLimitCents ?? null,
          requiredInvoiceDocs: defaultDocs,
          status: data.status ?? "Active",
          blocklistNote: data.blocklistNote ?? null,
          // Contact Book extras — drop blank array entries so an empty "Add email"
          // row never persists as "".
          emails: (data.emails ?? []).map((e) => e.trim()).filter(Boolean),
          phones: (data.phones ?? []).map((p) => p.trim()).filter(Boolean),
          address: data.address ?? null,
          zip: data.zip ?? null,
          usDot: data.usDot ?? null,
          notes: data.notes ?? null,
        },
      });
      await logAction(org, {
        action: "customer.create", entityType: "Customer", entityId: created.id,
        route: "POST /api/customers",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return created;
    });
    return NextResponse.json(customer);
  } catch (e) {
    // @@unique([orgId,name]) → a duplicate name is a 409, not a 500.
    if (isUniqueViolation(e)) {
      return NextResponse.json({ error: "A customer with this name already exists." }, { status: 409 });
    }
    captureError(e, { scope: "api.customers.POST" });
    return NextResponse.json({ error: "Failed to create customer" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  try {
    const body = await request.json().catch(() => ({}));
    const id = typeof body?.id === "string" ? body.id : null;
    if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });

    // deleteMany scoped by orgId → you can't delete another org's contact, and
    // a missing/other-org id is an idempotent 0-row result (→ 404). RLS is the
    // DB-level backstop. Load.customerId is onDelete:SetNull (loads keep their
    // denormalized customerName and lose the link) — but Order.customer is a
    // composite onDelete:Restrict (prisma/schema.prisma "model Order"), and
    // under P6 every load has an Order, so a contact with ANY history hits the
    // FK. The old comment here said "no FK RESTRICT to catch here" — false
    // since P6 (pre-existing 500, DEFECT_LOG C-28 instance D-2026-0829-6).
    // SAF-4a adds Claim.customer (composite Restrict) to the same route; the
    // catch below maps both to a typed 409.
    const count = await withOrg(org.orgId, async (tx) => {
      const result = await tx.customer.deleteMany({ where: { id, orgId: org.orgId } });
      if (result.count > 0) {
        await logAction(org, {
          action: "customer.delete", entityType: "Customer", entityId: id,
          route: "DELETE /api/customers",
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        }, tx);
      }
      return result.count;
    });
    if (count === 0) return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (e) {
    if (isFkViolation(e)) {
      return NextResponse.json(
        { error: "This contact has order or claim history and can't be deleted. Keep it, or void the claims first." },
        { status: 409 }
      );
    }
    captureError(e, { scope: "api.customers.DELETE" });
    return NextResponse.json({ error: "Failed to delete customer" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;
  try {
    const parsed = parseOr400(customerUpdateSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const { id, ...updateData } = parsed;
    // Was the email field part of THIS request body? (the schema is .partial(),
    // so an unrelated update — e.g. just changing terms — omits it entirely.)
    // Capture before the empty-string normalization below.
    const emailWritten = "email" in updateData;
    // Normalize an empty-string email to null (the schema allows "").
    if (updateData.email === "") updateData.email = null;
    // Drop blank entries from the extra emails/phones arrays (an empty "Add" row).
    if (updateData.emails) updateData.emails = updateData.emails.map((e) => e.trim()).filter(Boolean);
    if (updateData.phones) updateData.phones = updateData.phones.map((p) => p.trim()).filter(Boolean);

    const customer = await withOrg(org.orgId, async (tx) => {
      // Provenance (Phase 1a delivery gap): stamp emailSource="manual" ONLY when
      // the human actually CHANGED the address. The Contact Book edit form sends
      // the FULL object on every save, so "email is present in the body" is NOT
      // a confirmation — an owner editing just the phone would otherwise silently
      // restamp an OCR-seeded ("parsed") email as trusted and open the invoice
      // auto-send gate (adversarial finding, C-2). Typing/retyping the address
      // (value differs from the stored row) is the real owner-confirm act.
      // Clearing to null leaves the old source in place — harmless, the no_email
      // skip fires before provenance is ever read.
      if (emailWritten && updateData.email) {
        const current = await tx.customer.findFirst({
          where: { id, orgId: org.orgId },
          select: { email: true },
        });
        if (current && updateData.email !== current.email) {
          (updateData as { emailSource?: string }).emailSource = "manual";
        }
      }
      const result = await tx.customer.updateMany({ where: { id, orgId: org.orgId }, data: updateData });
      if (result.count === 0) return null;
      const updated = await tx.customer.findFirst({ where: { id, orgId: org.orgId } });
      await logAction(org, {
        action: "customer.update", entityType: "Customer", entityId: id,
        route: "PATCH /api/customers",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return updated;
    });
    if (customer === null) return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    return NextResponse.json(customer);
  } catch (e) {
    if (isUniqueViolation(e)) {
      return NextResponse.json({ error: "A customer with this name already exists." }, { status: 409 });
    }
    captureError(e, { scope: "api.customers.PUT" });
    return NextResponse.json({ error: "Failed to update customer" }, { status: 500 });
  }
}
