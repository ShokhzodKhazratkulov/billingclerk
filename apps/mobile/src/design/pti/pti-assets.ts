/**
 * Authored PTI artwork, with static imports so Metro includes every image.
 * Item/zone names are the v2 template's real keys. Unknown legacy keys return
 * no artwork: a plausible but wrong inspection picture is worse than none.
 * verify:pti:assets checks the template, mappings, files and decoded pixels.
 */
import airBrakes from '../../../assets/pti/air_brakes.png';
import beltsBattery from '../../../assets/pti/belts_battery.png';
import brakesRunningGear from '../../../assets/pti/brakes_running_gear.png';
import cabControls from '../../../assets/pti/cab_controls.png';
import coupling from '../../../assets/pti/coupling.png';
import deckAccess from '../../../assets/pti/deck_access.png';
import deckLocks from '../../../assets/pti/deck_locks.png';
import emergencyKit from '../../../assets/pti/emergency_kit.png';
import fluidsLeaks from '../../../assets/pti/fluids_leaks.png';
import heightClearance from '../../../assets/pti/height_clearance.png';
import hydraulics from '../../../assets/pti/hydraulics.png';
import lightsReflectors from '../../../assets/pti/lights_reflectors.png';
import parkingBrake from '../../../assets/pti/parking_brake.png';
import statusCritical from '../../../assets/pti/status_critical.png';
import statusDefect from '../../../assets/pti/status_defect.png';
import statusPass from '../../../assets/pti/status_pass.png';
import statusPhoto from '../../../assets/pti/status_photo_required.png';
import steering from '../../../assets/pti/steering.png';
import styleAnchor from '../../../assets/pti/style_anchor.png';
import suspensionFrame from '../../../assets/pti/suspension_frame.png';
import tiedownGear from '../../../assets/pti/tiedown_gear.png';
import tires from '../../../assets/pti/tires.png';
import vehiclesSecured from '../../../assets/pti/vehicles_secured.png';
import walkMap from '../../../assets/pti/walk_map.png';
import wheelsRims from '../../../assets/pti/wheels_rims.png';
import zoneCabRunning from '../../../assets/pti/zone_cab_running.png';
import zoneDecksHydraulics from '../../../assets/pti/zone_decks_hydraulics.png';
import zoneFrontEngine from '../../../assets/pti/zone_front_engine.png';
import zoneSecurementHeight from '../../../assets/pti/zone_securement_height.png';
import zoneWalkAround from '../../../assets/pti/zone_walk_around.png';

export const PTI_ITEM_ASSETS = {
  air_brakes: airBrakes,
  parking_brake: parkingBrake,
  steering,
  cab_controls: cabControls,
  emergency_kit: emergencyKit,
  fluids_leaks: fluidsLeaks,
  belts_battery: beltsBattery,
  lights_reflectors: lightsReflectors,
  tires,
  wheels_rims: wheelsRims,
  brakes_running_gear: brakesRunningGear,
  suspension_frame: suspensionFrame,
  coupling,
  hydraulics,
  deck_locks: deckLocks,
  deck_access: deckAccess,
  tiedown_gear: tiedownGear,
  vehicles_secured: vehiclesSecured,
  height_clearance: heightClearance,
} satisfies Record<string, number>;

export const PTI_ZONE_ASSETS = {
  cab_running: zoneCabRunning,
  front_engine: zoneFrontEngine,
  walk_around: zoneWalkAround,
  decks_hydraulics: zoneDecksHydraulics,
  securement_height: zoneSecurementHeight,
} satisfies Record<string, number>;

export const PTI_STATUS_ASSETS = {
  pass: statusPass,
  defect: statusDefect,
  critical: statusCritical,
  photo: statusPhoto,
} satisfies Record<string, number>;

export const PTI_WALK_MAP: number = walkMap;
/** Art-direction reference, deliberately not an inspection screen. */
export const PTI_STYLE_ANCHOR: number = styleAnchor;

export type PtiItemAssetKey = keyof typeof PTI_ITEM_ASSETS;
export type PtiZoneAssetKey = keyof typeof PTI_ZONE_ASSETS;
export type PtiStatusAssetKey = keyof typeof PTI_STATUS_ASSETS;

export function ptiItemAsset(key: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(PTI_ITEM_ASSETS, key)
    ? PTI_ITEM_ASSETS[key as PtiItemAssetKey]
    : undefined;
}

export function ptiZoneAsset(key: string): number | undefined {
  return Object.prototype.hasOwnProperty.call(PTI_ZONE_ASSETS, key)
    ? PTI_ZONE_ASSETS[key as PtiZoneAssetKey]
    : undefined;
}
