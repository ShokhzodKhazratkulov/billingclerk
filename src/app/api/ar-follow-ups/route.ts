/**
 * Active pauses list API — GET /api/ar-follow-ups
 *
 * R4 surface for the Agent Inbox's "Active pauses" strip: every ArFollowUp
 * currently pausing the dunning ladder for a broker (kind "promise" or
 * "dispute-hold"), with the broker's name joined in for display. Read-only,
 * admin + dispatcher + accountant (same view roles as GET /api/agent-actions — this is the
 * same "what is the AR agent doing" surface, not a decision).
 *
 * Thin route: auth gate → one withOrg read (status="active" only, positive
 * predicate — C-1) → a second read for the broker names (ArFollowUp has no
 * Prisma relation to Customer, just a bare customerId — see schema.prisma) →
 * shape → return. No business logic here (that lives in
 * ar-agent/reply-approve.ts, which WRITES these rows on a promise/dispute
 * approval).
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";

export async function GET() {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;

  try {
    const { rows, names } = await withOrg(org.orgId, async (tx) => {
      const rows = await tx.arFollowUp.findMany({
        // Positive predicate (C-1): status is a String, not nullable, so this is
        // a plain equality, never a `{not:}` on a nullable column.
        where: { orgId: org.orgId, status: "active" },
        orderBy: { pausedUntil: "asc" },
        select: {
          id: true,
          customerId: true,
          kind: true,
          pausedUntil: true,
          promisedDate: true,
          createdAt: true,
        },
      });

      // ArFollowUp has no Prisma relation to Customer (bare customerId column) —
      // one extra scoped lookup for the broker names shown on each pause row.
      const customerIds = Array.from(new Set(rows.map((r) => r.customerId)));
      const customers = customerIds.length
        ? await tx.customer.findMany({
            where: { orgId: org.orgId, id: { in: customerIds } },
            select: { id: true, name: true },
          })
        : [];
      const names = new Map(customers.map((c) => [c.id, c.name]));
      return { rows, names };
    });

    const shaped = rows.map((r) => ({
      id: r.id,
      customerId: r.customerId,
      brokerName: names.get(r.customerId) ?? null,
      kind: r.kind,
      pausedUntil: r.pausedUntil.toISOString(),
      promisedDate: r.promisedDate ? r.promisedDate.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));

    return NextResponse.json(shaped);
  } catch (error) {
    captureError(error, { scope: "api.ar-follow-ups.GET" });
    return NextResponse.json({ error: "Failed to fetch active follow-ups" }, { status: 500 });
  }
}
