import { NextRequest, NextResponse } from "next/server";
import { readRemittanceBatchTx } from "@/lib/payments/payment-read";
import { remittanceBatchParamsSchema } from "@/lib/payments/payment-route-input";
import { PAYMENT_ROLES, paymentRouteError } from "@/lib/payments/payment-route-support";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const org = await requireRole([...PAYMENT_ROLES]);
  if (org instanceof NextResponse) return org;
  try {
    const params = remittanceBatchParamsSchema.safeParse(await context.params);
    if (!params.success) {
      return NextResponse.json({ error: params.error.flatten() }, { status: 400 });
    }
    const batch = await withOrg(org.orgId, (tx) =>
      readRemittanceBatchTx(tx, org.orgId, params.data.id),
    );
    return NextResponse.json({ batch });
  } catch (error) {
    return paymentRouteError(error, "api.payments.batches.id.GET");
  }
}
