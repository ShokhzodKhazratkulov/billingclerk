/**
 * HotshotTruck PTI/DVIR checklist content — TWO frozen generations, exactly
 * as the car-haul module: v1 stays exported and unchanged for orgs seeded
 * before 2026-09-09 (C-65), v2 is the 19-item / 5-zone walk-order rewrite
 * with hotshot-specific breakaway, gooseneck and deck items.
 *
 * ORIGINAL v1 HEADER FOLLOWS.
 */

/**
 * HotshotTruck PTI/DVIR checklist content, v1 — frozen seed source of truth
 * (org-configurable later; no admin edit UI ships in this slice). Shares the
 * approach/engine/cab/emergency sections with the car-hauler checklist but
 * swaps the trailer-specific middle for breakaway brakes, gooseneck coupling,
 * and a bumper-pull deck instead of hydraulic car decks. ZERO server imports.
 */
import type {
  PtiChecklistItemDef,
  PtiChecklistSectionDef,
  PtiItemConditional,
} from "./mobile/pti-contract";

const item = (key: string, label: string, critical = false) => ({ key, label, critical });

export const HOTSHOT_V1_SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "approach_front",
    label: "Approach & Front",
    items: [
      item("vehicle_level", "Vehicle level, no leaning"),
      item("no_puddles", "No fluid puddles under rig"),
      item("body_panels", "Body panels intact"),
      item("dot_numbers", "DOT/MC numbers visible"),
    ],
  },
  {
    key: "engine",
    label: "Engine Compartment",
    items: [
      item("oil_level", "Oil level"),
      item("coolant_level", "Coolant level"),
      item("belts_hoses", "Belts & hoses"),
      item("battery", "Battery secure & connected"),
      item("no_leaks", "No leaks in engine bay"),
    ],
  },
  {
    key: "tires_wheels",
    label: "Tires & Wheels",
    items: [
      item("steer_tires", "Steer tires — tread & pressure"),
      item("dually_rears", "Dually rear tires — both wheels, tread & pressure", true),
      item("trailer_tires", "Trailer tires — tread & pressure"),
      item("lugs", "Wheel lugs tight"),
      item("rims", "Rims intact"),
    ],
  },
  {
    key: "brakes_breakaway",
    label: "Brakes & Breakaway",
    items: [
      item("service_brakes", "Service brakes respond", true),
      item("controller", "Trailer brake controller — in-cab check", true),
      item("breakaway_test", "Breakaway test — pull plunger, trailer brakes hold", true),
      item("breakaway_wiring", "Breakaway wiring — not spliced/frayed/exposed"),
      item("breakaway_battery", "Breakaway battery charged & secured", true),
    ],
  },
  {
    key: "coupling_gooseneck",
    label: "Coupling & Gooseneck",
    items: [
      item("coupler_locked", "Gooseneck/ball coupler engaged & locked", true),
      item("hitch_wear", "Hitch/ball wear acceptable"),
      item("chains_crossed", "Safety chains crossed, rated, secured", true),
      item("elec_plug", "Electrical plug secure & wiring intact"),
      item("landing_gear", "Landing gear raised & locked"),
    ],
  },
  {
    key: "lights",
    label: "Lights",
    items: [
      item("headlights", "Headlights"),
      item("brake_lights", "Brake lights"),
      item("turn_signals", "Turn signals — front & rear"),
      item("flashers", "Emergency flashers"),
      item("clearance", "Clearance & marker lights"),
      item("trailer_lights", "All trailer lights work"),
    ],
  },
  {
    key: "trailer_deck",
    label: "Trailer & Deck",
    items: [
      item("dovetail", "Dovetail/ramps condition & secured", true),
      item("deck_boards", "Deck boards intact"),
      item("anchors", "Tie-down anchors intact", true),
      item("positions", "Cargo secured per position", true),
      item("weight_dist", "Weight distribution correct across axles"),
    ],
  },
  {
    key: "cab",
    label: "Cab",
    items: [
      item("seatbelt", "Seat belt latches"),
      item("gauges", "All gauges working"),
      item("windshield", "Windshield clear"),
      item("wipers", "Wipers & defroster"),
      item("steering", "Steering play under 10°", true),
      item("mirrors", "Mirrors clean & adjusted"),
      item("horn", "Horn works"),
    ],
  },
  {
    key: "emergency",
    label: "Emergency Kit",
    items: [
      item("triangles", "3 reflective triangles"),
      item("extinguisher", "Fire extinguisher charged & secured"),
      item("prior_dvir", "Reviewed last DVIR (49 CFR 396.13)"),
    ],
  },
];

/** Mirrors CarhaulV2Item — kept local so this module stays import-free of the
 *  car-haul content (each generation's content is independently frozen). */
interface HotshotV2Item {
  key: string;
  label: string;
  critical?: boolean;
  help?: string;
  fed?: string;
  conditional?: PtiItemConditional;
}

const v2 = (input: HotshotV2Item): PtiChecklistItemDef => ({
  key: input.key,
  label: input.label,
  critical: input.critical ?? false,
  ...(input.help ? { help: input.help } : {}),
  ...(input.fed ? { federalPart: input.fed } : {}),
  ...(input.conditional ? { conditional: input.conditional } : {}),
});

/** 19 items · 5 zones · walk order, hotshot content. Same 10 critical items
 *  as the car-haul v2 list, with the gooseneck/breakaway/deck substitutions. */
export const HOTSHOT_V2_SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "cab_running",
    label: "In cab, engine running",
    walkOrder: 1,
    items: [
      v2({
        key: "trailer_brakes",
        label: "Trailer brakes and breakaway",
        critical: true,
        help: "Controller responds; pull the breakaway plunger and the trailer brakes hold; breakaway battery charged, secured, wiring not spliced or frayed.",
        fed: "Service brakes, including trailer brake connections",
      }),
      v2({
        key: "parking_brake",
        label: "Parking brake holds",
        critical: true,
        help: "Tug test at idle.",
        fed: "Parking (hand) brake",
      }),
      v2({
        key: "steering",
        label: "Steering — no excess play",
        critical: true,
        help: "Play at the rim within spec; no binding or noise.",
        fed: "Steering mechanism",
      }),
      v2({
        key: "cab_controls",
        label: "Horn, wipers, mirrors, windshield, gauges, seat belt",
        help: "One stop: washers spray, mirrors set, no warning lamps latched, belt latches.",
        fed: "Horn · Windshield wipers · Rear-vision mirrors",
      }),
      v2({
        key: "emergency_kit",
        label: "Emergency kit complete",
        help: "Extinguisher charged and mounted, 3 reflective triangles, spare fuses.",
        fed: "Emergency equipment (393.95)",
      }),
    ],
  },
  {
    key: "front_engine",
    label: "Front & engine bay",
    walkOrder: 2,
    items: [
      v2({
        key: "fluids_leaks",
        label: "Fluids and leaks",
        help: "Oil and coolant at level; no puddles under the rig, no wet lines.",
      }),
      v2({
        key: "belts_battery",
        label: "Belts, hoses, battery",
        help: "No fraying or bulges; battery secure, terminals clean and connected.",
      }),
    ],
  },
  {
    key: "walk_around",
    label: "Walk-around — driver side, rear, passenger side",
    walkOrder: 3,
    items: [
      v2({
        key: "lights_reflectors",
        label: "Lights, reflectors and conspicuity tape",
        help: "Switch them on first. Truck and trailer, all positions, incl. 4-way flashers.",
        fed: "Lighting devices and reflectors",
      }),
      v2({
        key: "tires",
        label: "Tires — every position, both duals",
        help: "Tread ≥4/32\" steer, ≥2/32\" other; check BETWEEN the duals for a flat, no separation, exposed ply or sidewall knots.",
        fed: "Tires (393.75)",
      }),
      v2({
        key: "wheels_rims",
        label: "Wheels, rims, lugs, hub seals",
        help: "No cracks, no loose or missing nuts, no rust streaks; hubs not leaking.",
        fed: "Wheels and rims",
      }),
      v2({
        key: "brakes_running_gear",
        label: "Brake lines, drums and running gear",
        critical: true,
        help: "No leaks, chafing or loose parts; drums and pads within spec.",
        fed: "Service brakes",
      }),
      v2({
        key: "suspension_frame",
        label: "Suspension, axles, frame and body",
        help: "No broken leaves or shifted axles; frame, body panels and cross-members free of cracks.",
      }),
      v2({
        key: "coupling",
        label: "Coupling — gooseneck, chains, plug, landing gear",
        critical: true,
        conditional: "trailer",
        help: "Coupler engaged and locked, hitch/ball wear acceptable, safety chains crossed and rated, electrical plug secure, landing gear raised and locked.",
        fed: "Coupling devices",
      }),
    ],
  },
  {
    key: "deck_gooseneck",
    label: "Deck & gooseneck",
    walkOrder: 4,
    items: [
      v2({
        key: "dovetail_ramps",
        label: "Dovetail and ramps",
        critical: true,
        conditional: "trailer",
        help: "Ramps stowed and pinned, hinges and springs sound, dovetail not bent or cracked.",
      }),
      v2({
        key: "deck_floor",
        label: "Deck boards, stake pockets, rub rail",
        conditional: "trailer",
        help: "No rotten or missing boards; deck clear of ice, fluids and debris.",
      }),
      v2({
        key: "anchor_points",
        label: "Tie-down anchors, D-rings and winches",
        critical: true,
        conditional: "trailer",
        help: "No cracks, deformation or non-original welds; winches turn and hold.",
      }),
    ],
  },
  {
    key: "securement_height",
    label: "Load securement & height",
    walkOrder: 5,
    items: [
      v2({
        key: "tiedown_gear",
        label: "Straps, chains and ratchets",
        critical: true,
        conditional: "loaded",
        help: "CVSA out-of-service: knots, >25% of stitches broken, cuts over 3/4\" on 4\" web, chain worn ≥20%; aggregate working load limit at least half the cargo weight (393.106).",
      }),
      v2({
        key: "cargo_secured",
        label: "Cargo secured and weight distributed",
        critical: true,
        conditional: "loaded",
        help: "Every piece blocked or braced against forward, rearward and lateral movement; load balanced across the axles, no axle over its rating (393.100).",
      }),
      v2({
        key: "height_clearance",
        label: "Height, width and overhang measured",
        critical: true,
        conditional: "loaded",
        help: "Overall height against the state limit (13'6\"–14'), width within 8'6\", rear overhang flagged and within the state limit.",
      }),
    ],
  },
];
