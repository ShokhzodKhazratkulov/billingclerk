/**
 * Explicit, hand-authored coordinates for the isolated Haulspan Trip Pilot.
 * These are SAMPLE planning points, not asserted business locations and not
 * Mapbox geocoding output. Production customer freight never imports them.
 */
export const TRIP_PILOT_ORG_ID = "org_trip_pilot" as const;
export const TRIP_PILOT_EXPECTED_TRIP_COUNT = 2;
export const TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT = 12;

export interface TripPilotRouteLocation {
  address: string;
  city: string;
  state: "TX" | "OK";
  postalCode: string;
  latitude: number;
  longitude: number;
}

export const TRIP_PILOT_ROUTE_LOCATIONS = {
  "Manheim Dallas": { address: "Sample location · Southwest Dallas", city: "Dallas", state: "TX", postalCode: "75236", latitude: 32.7068, longitude: -96.919 },
  "Copart Dallas South": { address: "Sample location · Dallas South", city: "Wilmer", state: "TX", postalCode: "75172", latitude: 32.5894, longitude: -96.6784 },
  "ACV Houston": { address: "Sample location · Northwest Houston", city: "Houston", state: "TX", postalCode: "77041", latitude: 29.8999, longitude: -95.6392 },
  "Houston Auto Center": { address: "Sample location · Central Houston", city: "Houston", state: "TX", postalCode: "77002", latitude: 29.7604, longitude: -95.3698 },
  "Austin Dealer Services": { address: "Sample location · Central Austin", city: "Austin", state: "TX", postalCode: "78701", latitude: 30.2672, longitude: -97.7431 },
  "San Antonio Auto Auction": { address: "Sample location · Central San Antonio", city: "San Antonio", state: "TX", postalCode: "78205", latitude: 29.4241, longitude: -98.4936 },
  "ADESA Dallas": { address: "Sample location · Hutchins", city: "Hutchins", state: "TX", postalCode: "75141", latitude: 32.628, longitude: -96.718 },
  "America's Auto Auction San Antonio": { address: "Sample location · Northeast San Antonio", city: "Live Oak", state: "TX", postalCode: "78233", latitude: 29.5652, longitude: -98.3474 },
  "OPENLANE Austin": { address: "Sample location · South Austin", city: "Buda", state: "TX", postalCode: "78610", latitude: 30.084, longitude: -97.84 },
  "Austin Luxury Motors": { address: "Sample location · North Austin", city: "Austin", state: "TX", postalCode: "78750", latitude: 30.438, longitude: -97.772 },
  "Houston Fleet Center": { address: "Sample location · East Houston", city: "Houston", state: "TX", postalCode: "77029", latitude: 29.776, longitude: -95.276 },
  "Fort Worth Dealer Row": { address: "Sample location · Central Fort Worth", city: "Fort Worth", state: "TX", postalCode: "76102", latitude: 32.7555, longitude: -97.3308 },
  "Copart Odessa": { address: "Sample location · Odessa", city: "Odessa", state: "TX", postalCode: "79761", latitude: 31.8457, longitude: -102.3676 },
  "Dallas Reconditioning Center": { address: "Sample location · West Dallas", city: "Dallas", state: "TX", postalCode: "75212", latitude: 32.742, longitude: -96.873 },
  "Manheim Waco": { address: "Sample location · Waco", city: "Waco", state: "TX", postalCode: "76701", latitude: 31.5493, longitude: -97.1467 },
  "Laredo Auto Exchange": { address: "Sample location · Laredo", city: "Laredo", state: "TX", postalCode: "78040", latitude: 27.5064, longitude: -99.5075 },
  "Oklahoma City Dealer Services": { address: "Sample location · Oklahoma City", city: "Oklahoma City", state: "OK", postalCode: "73102", latitude: 35.4676, longitude: -97.5164 },
} as const satisfies Record<string, TripPilotRouteLocation>;

export const TRIP_PILOT_LOAD_ROUTES = [
  { loadNumber: "PILOT-1001", origin: "Manheim Dallas", destination: "Houston Auto Center" },
  { loadNumber: "PILOT-1002", origin: "Copart Dallas South", destination: "Austin Dealer Services" },
  { loadNumber: "PILOT-1003", origin: "ACV Houston", destination: "San Antonio Auto Auction" },
  { loadNumber: "PILOT-2001", origin: "ADESA Dallas", destination: "Austin Luxury Motors" },
  { loadNumber: "PILOT-2002", origin: "America's Auto Auction San Antonio", destination: "Houston Fleet Center" },
  { loadNumber: "PILOT-2003", origin: "OPENLANE Austin", destination: "Fort Worth Dealer Row" },
  { loadNumber: "PILOT-3001", origin: "Copart Odessa", destination: "Dallas Reconditioning Center" },
  { loadNumber: "PILOT-3002", origin: "Manheim Waco", destination: "Laredo Auto Exchange" },
  { loadNumber: "PILOT-3003", origin: "ACV Houston", destination: "Oklahoma City Dealer Services" },
] as const;
