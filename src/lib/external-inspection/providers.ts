/** Approved destinations, never inferred from a broker's display name. Shared with native. */
export const INSPECTION_PROVIDER_IDS = [
  "central-dispatch", "carsarrive-plus", "super-dispatch", "vinlocity", "carpool", "ship-cars",
] as const;
export type InspectionProviderId = (typeof INSPECTION_PROVIDER_IDS)[number];

export interface InspectionProvider {
  id: InspectionProviderId;
  name: string;
  iosStoreUrl: string;
  androidStoreUrl: string;
  website: string;
  /** Only documented universal-link hosts may be used for an order-specific link. */
  orderLinkHosts: readonly string[];
}

/** Publisher listings verified 2026-09-11. Schemes are deliberately not guessed. */
export const INSPECTION_PROVIDERS: readonly InspectionProvider[] = [
  {
    id: "central-dispatch", name: "Central Dispatch",
    iosStoreUrl: "https://apps.apple.com/us/app/centraldispatch-carrier-hub/id6469280412",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=com.coxauto.logistics.mobile.cd",
    website: "https://www.centraldispatch.com/features/carrier-app",
    orderLinkHosts: [],
  },
  {
    id: "carsarrive-plus", name: "CarsArrive Plus",
    iosStoreUrl: "https://apps.apple.com/us/app/carsarrive-plus/id1566419386",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=com.openlane.mobile.carsarriveplus",
    website: "https://www.carsarrive.com", orderLinkHosts: [],
  },
  {
    id: "super-dispatch", name: "Super Dispatch",
    iosStoreUrl: "https://apps.apple.com/us/app/super-dispatch-bol-app-epod/id921598152",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=com.mysuperdispatch.android",
    website: "https://superdispatch.com/driver-app/", orderLinkHosts: [],
  },
  {
    id: "vinlocity", name: "VINlocity Carrier",
    iosStoreUrl: "https://apps.apple.com/us/app/vinlocity-carrier/id1486653323",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=com.backupparachute.vinlocity.carrier",
    website: "https://acertusdelivers.com/carriers/", orderLinkHosts: [],
  },
  {
    id: "carpool", name: "Carpool Logistics",
    iosStoreUrl: "https://apps.apple.com/us/app/carpool-logistics/id1631357531",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=com.carpoollogistics.driver",
    website: "https://carpoollogistics.com/carriers/", orderLinkHosts: [],
  },
  {
    id: "ship-cars", name: "Ship.Cars SmartHaul",
    iosStoreUrl: "https://apps.apple.com/us/app/smarthaul-app-by-ship-cars/id1271063208",
    androidStoreUrl: "https://play.google.com/store/apps/details?id=cars.ship.epod.mobile",
    website: "https://ship.cars/solutions/carriers/driver-app/", orderLinkHosts: [],
  },
];

export function inspectionProvider(id: unknown): InspectionProvider | null {
  return INSPECTION_PROVIDERS.find((provider) => provider.id === id) ?? null;
}

export function providerStoreUrl(id: InspectionProviderId, platform: string): string {
  const provider = inspectionProvider(id);
  if (!provider) throw new Error("Inspection application is not configured.");
  return platform === "ios" ? provider.iosStoreUrl
    : platform === "android" ? provider.androidStoreUrl : provider.website;
}
