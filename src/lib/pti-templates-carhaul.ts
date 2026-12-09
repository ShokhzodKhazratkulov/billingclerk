/**
 * CarHaulTruck PTI/DVIR checklist content — TWO frozen generations.
 *
 * v1 (CARHAUL_V1_SECTIONS, contentVersion 1) is kept EXPORTED and unchanged:
 * orgs seeded before 2026-09-09 still hold it, queued offline drafts still
 * submit against it, and pti-templates.test.ts asserts both generations
 * validate their own submissions (C-65 expand/contract — v1 is retired one
 * release later, never in the same one).
 *
 * v2 (CARHAUL_V2_SECTIONS, contentVersion 2) is the exception-based rewrite:
 * 19 items in 5 zones in CDL walk order, 10 critical, every one of the 11
 * federal parts of 49 CFR 392.7 / 396.11(a)(1) covered. See
 * docs/mobile/pti-redesign-2026-09-09/PTI_FLOW_SPEC.md §3.
 *
 * ORIGINAL v1 HEADER FOLLOWS.
 */

/**
 * CarHaulTruck PTI/DVIR checklist content, v1 — frozen seed source of truth
 * (org-configurable later; no admin edit UI ships in this slice). Content is
 * the owner's CoDriver checklist upgraded to item-level Pass/Fail/NA tracking
 * plus car-haul-specific sections (decks/hydraulics, cargo securement,
 * height/clearance). ZERO server imports — only the shared contract type.
 */
import type {
  PtiChecklistItemDef,
  PtiChecklistSectionDef,
  PtiItemConditional,
} from "./mobile/pti-contract";

const item = (key: string, label: string, critical = false) => ({ key, label, critical });

export const CARHAUL_V1_SECTIONS: PtiChecklistSectionDef[] = [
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
      item("drive_tires", "Drive tires — tread & pressure"),
      item("lugs", "Wheel lugs tight"),
      item("rims", "Rims intact"),
      item("hub_seals", "Hub seals — no leakage"),
    ],
  },
  {
    key: "brakes_air",
    label: "Brakes & Air",
    items: [
      item("chambers", "Brake chambers secure", true),
      item("slack_adjusters", "Slack adjusters OK", true),
      item("air_lines", "Air lines secure"),
      item("air_builds", "Air pressure builds correctly", true),
      item("brake_hoses", "Brake hoses — no leaks", true),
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
      item("loading_lights", "Loading/deck lights work"),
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
    key: "deck_hydraulics",
    label: "Decks & Hydraulics",
    items: [
      item("hyd_leaks", "Hydraulic system — no leaks", true),
      item("ramps_motion", "Ramps/decks move full range", true),
      item("deck_pins", "Deck pins & locks fully seated", true),
      item("winch_mounts", "Winch mounts secure", true),
      item("winch_cables", "Winch cables/ratchets — no fraying or kinks", true),
      item("hook_latches", "Hooks & safety latches function"),
    ],
  },
  {
    key: "securement",
    label: "Cargo Securement",
    items: [
      item("straps_chains", "Chains/straps rated & undamaged (WLL)", true),
      item("wheel_straps", "Wheel straps/soft ties condition", true),
      item("anchors", "Anchor points/D-rings intact — no cracks/deformation", true),
      item("spares", "Spare straps/chains on hand"),
      item("positions", "Each loaded position secured", true),
    ],
  },
  {
    key: "clearance_height",
    label: "Height & Clearance",
    items: [
      item("height_known", "Load height measured & known", true),
      item("headramp", "Headramp/headboard intact"),
      item("overhang", "No illegal overhang"),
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

/** v2 item builder. Every optional key is OMITTED when unset rather than set
 *  to `undefined`: this content is serialized straight into
 *  PtiChecklistTemplate.sections as JSONB, and `undefined` would land as an
 *  explicit `null` no client asked for. */
interface CarhaulV2Item {
  key: string;
  label: string;
  critical?: boolean;
  help?: string;
  /** 49 CFR 392.7 / 396.11(a)(1) part covered. */
  fed?: string;
  conditional?: PtiItemConditional;
}

const v2 = (input: CarhaulV2Item): PtiChecklistItemDef => ({
  key: input.key,
  label: input.label,
  critical: input.critical ?? false,
  ...(input.help ? { help: input.help } : {}),
  ...(input.fed ? { federalPart: input.fed } : {}),
  ...(input.conditional ? { conditional: input.conditional } : {}),
});

/**
 * 19 items · 5 zones · walk order. `critical: true` still means the server
 * forces a note AND OutOfService severity on a Fail (pti-validation.ts), so
 * lights and tires are deliberately NON-critical: one dead marker lamp must
 * not ground a rig, and the driver can still choose Out of service himself.
 */
export const CARHAUL_V2_SECTIONS: PtiChecklistSectionDef[] = [
  {
    key: "cab_running",
    label: "In cab, engine running",
    walkOrder: 1,
    items: [
      v2({
        key: "air_brakes",
        label: "Air brakes build and hold",
        critical: true,
        help: "50→90 psi in under 3 min, no leak-down, low-air warning sounds.",
        fed: "Service brakes, including trailer brake connections",
      }),
      v2({
        key: "parking_brake",
        label: "Parking brakes hold — tractor and trailer",
        critical: true,
        help: "Tug test at idle. Not caged.",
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
        help: "Switch them on first. All positions incl. deck lights, 4-way flashers, and lamps on any overhanging vehicle.",
        fed: "Lighting devices and reflectors",
      }),
      v2({
        key: "tires",
        label: "Tires — every position",
        help: "Tread ≥4/32\" steer, ≥2/32\" other; no separation, exposed ply, sidewall knots, leaks or heat.",
        fed: "Tires (393.75)",
      }),
      v2({
        key: "wheels_rims",
        label: "Wheels, rims, lugs, hub oil",
        help: "No cracks, no loose or missing nuts, no rust streaks; hub oil at level and not discolored.",
        fed: "Wheels and rims",
      }),
      v2({
        key: "brakes_running_gear",
        label: "Brake chambers, slack adjusters, hoses, air lines",
        critical: true,
        help: "No leaks, chafing, cracked hoses or loose parts; slack travel within spec.",
        fed: "Service brakes",
      }),
      v2({
        key: "suspension_frame",
        label: "Suspension, airbags, frame and body",
        help: "Airbags at ride height, no broken leaves or shifted axles; frame, body panels and cross-members free of cracks.",
      }),
      v2({
        key: "coupling",
        label: "Coupling — fifth wheel, glad hands, hoses",
        critical: true,
        conditional: "trailer",
        help: "Locked with safety pin in, tug test passed; air, electrical and hydraulic lines connected and leak-free.",
        fed: "Coupling devices",
      }),
    ],
  },
  {
    key: "decks_hydraulics",
    label: "Decks & hydraulics",
    walkOrder: 4,
    items: [
      v2({
        key: "hydraulics",
        label: "Hydraulic system",
        critical: true,
        help: "Fluid at level; no leaks at tank, pump, hoses or cylinders; PTO engages; decks hold with no drift over ~30 s.",
      }),
      v2({
        key: "deck_locks",
        label: "Deck pins, post locks, ramp and skid latches",
        critical: true,
        help: "Every pin and latch fully seated; skids and ramps not bent or broken; lift-nut wear gap within the go/no-go gauge on screw decks, if equipped.",
      }),
      v2({
        key: "deck_access",
        label: "Headramp, runways, ladders, grab handles, non-skid",
        help: "No cracks or missing parts; decks clear of ice, fluids and debris.",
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
        label: "Straps, chains, ratchets and anchor points",
        critical: true,
        conditional: "loaded",
        help: "CVSA out-of-service: knots, >25% of stitches broken, cuts over 3/4\" on 4\" web, chain worn ≥20%, non-original welds; no missing sleeves or cleats, no cracked pooch holes (393.104).",
      }),
      v2({
        key: "vehicles_secured",
        label: "Every vehicle secured",
        critical: true,
        conditional: "loaded",
        help: "4 tiedowns per car (carrier policy; federal minimum 2 front and rear under 10,000 lb per 393.128, 4 at or above per 393.130). Winch cables, L-arms and tie-down bars sound.",
      }),
      v2({
        key: "height_clearance",
        label: "Height and clearance measured",
        critical: true,
        conditional: "loaded",
        help: "Overall height against the state limit (13'6\"–14') by height stick; deck-to-deck and cargo-to-headramp clearance; rear overhang ≤4 ft (6 ft under the stinger exemption through 2029-02-15).",
      }),
    ],
  },
];
