/**
 * The maintenance SERVICE CATALOG (FLT-2′, Wave D; REF §8 BORROW 11 — "a
 * server-side, grouped service vocabulary is the difference between a
 * maintenance module and a free-text repair log … seed data, not an
 * engine"). A closed, grouped list of the services a car-haul shop bills;
 * work-order lines and preventive schedules name a `serviceKey` from it and
 * carry their own free-text description for the specifics.
 *
 * Keys are stable identifiers (never renamed; a retired service is kept and
 * marked `retired: true` so history still resolves). Deliberately a CODE
 * catalog and not a per-org table: the plan (§7 row 13) records it as the
 * vocabulary FLT-4 needs on day one, and at the current fleet size a
 * per-org editor would be chrome around a list nobody edits. `Other` in
 * every group is the escape hatch, with the description carrying the text.
 *
 * ZERO-SERVER-IMPORT: imports nothing. Both the line editor (client) and the
 * validators (server) read it.
 */
export interface ServiceGroup {
  readonly key: string;
  readonly label: string;
  readonly services: ReadonlyArray<ServiceSpec>;
}
export interface ServiceSpec {
  readonly key: string;
  readonly label: string;
  /** Preventive-maintenance default interval hints — a schedule may override. */
  readonly defaultIntervalMiles?: number;
  readonly defaultIntervalDays?: number;
  readonly retired?: boolean;
}

const g = (key: string, label: string, services: ReadonlyArray<ServiceSpec>): ServiceGroup => ({ key, label, services });
const s = (key: string, label: string, extra: Partial<ServiceSpec> = {}): ServiceSpec => ({ key, label, ...extra });

export const SERVICE_CATALOG: ReadonlyArray<ServiceGroup> = [
  g("pm", "Preventive maintenance", [
    s("pm.oil-change", "Engine oil & filter", { defaultIntervalMiles: 25_000, defaultIntervalDays: 180 }),
    s("pm.fuel-filter", "Fuel filter", { defaultIntervalMiles: 25_000 }),
    s("pm.air-filter", "Air filter", { defaultIntervalMiles: 50_000 }),
    s("pm.coolant", "Coolant service", { defaultIntervalMiles: 100_000, defaultIntervalDays: 730 }),
    s("pm.dot-annual", "DOT annual inspection (396.17)", { defaultIntervalDays: 365 }),
    s("pm.lube", "Chassis lube", { defaultIntervalMiles: 15_000 }),
    s("pm.dpf", "DPF / aftertreatment service", { defaultIntervalMiles: 200_000 }),
    s("pm.transmission", "Transmission service", { defaultIntervalMiles: 250_000 }),
    s("pm.differential", "Differential service", { defaultIntervalMiles: 250_000 }),
    s("pm.other", "Other preventive"),
  ]),
  g("engine", "Engine & drivetrain", [
    s("engine.diagnostic", "Diagnostic / fault code"),
    s("engine.belts", "Belts & tensioners"),
    s("engine.turbo", "Turbocharger"),
    s("engine.egr", "EGR / emissions"),
    s("engine.injectors", "Injectors"),
    s("engine.clutch", "Clutch"),
    s("engine.transmission-repair", "Transmission repair"),
    s("engine.driveline", "Driveline / U-joints"),
    s("engine.cooling", "Cooling system repair"),
    s("engine.other", "Other engine"),
  ]),
  g("brakes", "Brakes & wheels", [
    s("brakes.pads-shoes", "Brake pads / shoes"),
    s("brakes.drums-rotors", "Drums / rotors"),
    s("brakes.chambers", "Brake chambers / slack adjusters"),
    s("brakes.abs", "ABS repair"),
    s("brakes.air-system", "Air system / dryer"),
    s("brakes.wheel-seal", "Wheel seal / bearing"),
    s("brakes.other", "Other brakes"),
  ]),
  g("tires", "Tires", [
    s("tires.replace", "Tire replacement"),
    s("tires.rotate", "Tire rotation", { defaultIntervalMiles: 25_000 }),
    s("tires.repair", "Flat repair"),
    s("tires.alignment", "Alignment"),
    s("tires.balance", "Balance"),
    s("tires.other", "Other tires"),
  ]),
  g("electrical", "Electrical & lighting", [
    s("electrical.lights", "Lights / markers"),
    s("electrical.battery", "Battery"),
    s("electrical.alternator", "Alternator / starter"),
    s("electrical.wiring", "Wiring / harness"),
    s("electrical.abs-light", "ABS / dash warning"),
    s("electrical.other", "Other electrical"),
  ]),
  g("carhaul", "Car-haul deck & hydraulics", [
    s("carhaul.hydraulic-cylinder", "Hydraulic cylinder / ram"),
    s("carhaul.hydraulic-hose", "Hydraulic hose / fitting"),
    s("carhaul.hydraulic-pump", "Hydraulic pump / PTO"),
    s("carhaul.deck-repair", "Deck / ramp repair"),
    s("carhaul.deck-pin", "Deck pins / locks"),
    s("carhaul.winch", "Winch"),
    s("carhaul.tie-down", "Tie-downs / straps / chains"),
    s("carhaul.skid", "Skids / wheel straps"),
    s("carhaul.other", "Other deck / hydraulics"),
  ]),
  g("body", "Body, cab & glass", [
    s("body.windshield", "Windshield / glass"),
    s("body.mirrors", "Mirrors"),
    s("body.doors", "Doors / latches"),
    s("body.bodywork", "Body repair / paint"),
    s("body.seat", "Seat / interior"),
    s("body.hvac", "Cab HVAC"),
    s("body.other", "Other body"),
  ]),
  g("suspension", "Suspension & steering", [
    s("suspension.airbag", "Air bag / leveling valve"),
    s("suspension.shocks", "Shocks"),
    s("suspension.springs", "Springs / hangers"),
    s("suspension.steering", "Steering / tie rod"),
    s("suspension.kingpin", "Kingpin"),
    s("suspension.fifth-wheel", "Fifth wheel / coupling"),
    s("suspension.other", "Other suspension"),
  ]),
  g("trailer", "Trailer", [
    s("trailer.landing-gear", "Landing gear"),
    s("trailer.lights", "Trailer lights / 7-way"),
    s("trailer.brakes", "Trailer brakes"),
    s("trailer.frame", "Frame / crossmember"),
    s("trailer.other", "Other trailer"),
  ]),
  g("road", "Road service & towing", [
    s("road.tow", "Towing"),
    s("road.roadside", "Roadside service call"),
    s("road.jumpstart", "Jump start"),
    s("road.other", "Other road service"),
  ]),
  g("shop", "Shop & fees", [
    s("shop.labor", "Shop labor"),
    s("shop.supplies", "Shop supplies"),
    s("shop.environmental", "Environmental fee"),
    s("shop.tax", "Tax"),
    s("shop.other", "Other fee"),
  ]),
];

const BY_KEY: ReadonlyMap<string, { group: ServiceGroup; service: ServiceSpec }> = new Map(
  SERVICE_CATALOG.flatMap((group) => group.services.map((service) => [service.key, { group, service }] as const))
);

export const SERVICE_KEYS: ReadonlyArray<string> = [...BY_KEY.keys()];

export function isServiceKey(value: string): boolean {
  return BY_KEY.has(value);
}

export function serviceSpec(key: string): { group: ServiceGroup; service: ServiceSpec } | null {
  return BY_KEY.get(key) ?? null;
}

/** "Brakes & wheels · Brake pads / shoes"; the raw key when unknown (never blank). */
export function serviceLabel(key: string | null | undefined): string {
  if (!key) return "—";
  const hit = BY_KEY.get(key);
  return hit ? `${hit.group.label} · ${hit.service.label}` : key;
}
