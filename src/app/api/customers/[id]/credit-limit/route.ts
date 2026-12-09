import { NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { requireOrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { readCustomerCreditFactsTx } from "@/lib/credit-limit-server";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await requireOrgSession();
  if (actor instanceof NextResponse) return actor;
  const { id } = await params;
  try {
    const facts = await withOrg(actor.orgId, (tx) =>
      readCustomerCreditFactsTx(tx, actor.orgId, id)
    );
    if (!facts) {
      return NextResponse.json({ error: "Customer not found" }, { status: 404 });
    }
    return NextResponse.json(facts);
  } catch (error) {
    captureError(error, { scope: "api.customers.credit-limit.GET" });
    return NextResponse.json({ error: "Failed to load credit exposure" }, { status: 500 });
  }
}
