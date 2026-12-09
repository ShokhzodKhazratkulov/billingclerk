import type { CustomerUpdateLoadFacts } from "@/components/load-customer-updates-state";
import type { Load } from "@/lib/hooks/use-loads";

export type CustomerUpdateLoad = Pick<
  Load,
  | "id"
  | "loadNumber"
  | "status"
  | "origin"
  | "destination"
  | "pickupDate"
  | "promisedDeliveryDate"
  | "delayReason"
  | "customer"
>;

export function loadFacts(load: CustomerUpdateLoad): CustomerUpdateLoadFacts {
  return {
    id: load.id,
    loadNumber: load.loadNumber,
    status: load.status,
    origin: load.origin,
    destination: load.destination,
    pickupDate: load.pickupDate,
    promisedDeliveryDate: load.promisedDeliveryDate,
    delayReason: load.delayReason,
  };
}
