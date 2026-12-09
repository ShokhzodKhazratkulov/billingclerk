import { isDriverCollectionMethod } from "@/lib/collection-method";
import { Badge } from "@/components/kit/badge";

/**
 * The one Dispatch rendering contract for BILL vs COD.
 *
 * `paymentMethod` is the authoritative server column used by AR exclusion;
 * free-form payment terms must never drive this badge. Every Dispatch surface
 * shows the classification explicitly so an operator never has to infer Bill
 * from the absence of COD.
 */
export function DispatchPaymentBadge({
  paymentMethod,
  showBill = false,
}: {
  paymentMethod: string | null | undefined;
  showBill?: boolean;
}) {
  if (isDriverCollectionMethod(paymentMethod)) {
    return (
      <Badge variant="success" className="px-1 py-0 text-2xs leading-4">
        {paymentMethod}
      </Badge>
    );
  }
  if (!showBill || paymentMethod !== "BILL") return null;
  return (
    <Badge variant="outline" className="px-1 py-0 text-2xs leading-4">
      Bill
    </Badge>
  );
}
