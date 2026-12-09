# PTI visual kit — image-model prompts (ChatGPT / GPT Image)

Purpose: a driver who does not read English must recognise every pre-trip inspection zone and item from a picture. One kit, one style, generated in one sitting so every image matches. Keyed to the v2 car-haul template (`src/lib/pti-templates-carhaul.ts`: 5 zones, 19 items, 10 critical).

## How to generate (do this once, in order)

1. Open one ChatGPT conversation with the image model. Paste the MASTER STYLE block first, then generate the STYLE ANCHOR image. Every later prompt says "same style as the previous image".
2. Generate in this order: style anchor → walk-order map → 5 zone heroes → 19 item pictograms → 4 status marks. Do not skip ahead; the anchor keeps the stroke weight and colours consistent.
3. Ask for **transparent background, 2048×2048 (1:1) for pictograms, 2048×1365 (3:2) for zone heroes and the map**. Export PNG. The app scales them to 3x assets.
4. File names are the template keys below (`air_brakes.png` …). The app wires images by key, so a wrong name is a missing picture.
5. Review each image at phone size (about 96 px for pictograms) in bright light. If a part is not recognisable at that size, regenerate with "simplify, fewer lines, thicker outline".

## MASTER STYLE (paste first, keep for the whole batch)

> You are producing a consistent pictogram kit for a truck driver app. Style: flat vector line art, single stroke weight (about 3 px at 1024 px), near-black ink `#0B1220` outlines on a transparent background, flat fills only in light grey `#EEF1F5`. Exactly ONE accent colour, Electric Blue `#2952F5`, used ONLY to highlight the part the driver must inspect; nothing else is blue. No text, no letters, no numbers, no arrows unless the prompt asks for a direction, no people, no faces, no logos, no gradients, no shadows, no photorealism, no 3D. Centred subject, 10% padding on every side, front or side elevation view (never isometric), minimal detail, high contrast so it reads in sunlight at 96 px. The vehicle is a North American car hauler: a conventional stinger tractor with a multi-level hydraulic car-carrier trailer carrying passenger cars. Same style for every image in this batch.

### Style anchor (generate first)

> Using the master style: a side elevation of a car-hauler stinger tractor with a two-level hydraulic trailer carrying six small passenger cars, whole rig in ink line art on transparent background, no accent colour yet. 3:2.

## Walk-order map (1 image, 3:2) — `walk_map.png`

> Same style as the previous image. Side elevation of the same car hauler. Draw five soft light-grey `#EEF1F5` rounded regions over the rig marking the inspection walk in order: (1) the cab, (2) the front hood and engine bay, (3) the whole side and rear running gear from the front wheels to the last trailer axle, (4) the trailer decks and hydraulic posts, (5) the cars on the decks with their tie-downs and the top clearance line. Put a large plain numeral 1–5 in Electric Blue `#2952F5` in each region; numerals are the only text allowed. Transparent background.

## Zone heroes (5 images, 3:2)

`zone_cab_running.png` — **In cab, engine running**
> Same style. Interior view from the driver's seat of a truck cab: steering wheel, dashboard with round gauges, air-brake push-pull knobs on the dash, a seat belt across the seat. The air-brake knobs and the gauge cluster are highlighted in Electric Blue. No text on the gauges.

`zone_front_engine.png` — **Front & engine bay**
> Same style. Front three-quarter view of a conventional truck with the hood tilted forward and open, exposing the engine, belts, hoses and battery. The open engine bay is highlighted in Electric Blue. Transparent background.

`zone_walk_around.png` — **Walk-around: driver side, rear, passenger side**
> Same style. Side elevation of the full car hauler. A thin Electric Blue dashed path runs along the ground from the driver door, back along the driver side, around the rear of the trailer and forward along the passenger side, ending at the passenger door, with a single small arrowhead showing direction. The path is the only blue element.

`zone_decks_hydraulics.png` — **Decks & hydraulics**
> Same style. Side elevation of only the car-carrier trailer, upper deck raised on its hydraulic posts, one hydraulic cylinder extended. The hydraulic cylinders, deck pins and the ramp latches are highlighted in Electric Blue. No cars on the decks.

`zone_securement_height.png` — **Load securement & height**
> Same style. Side elevation of the trailer with four small cars on two decks. Each car has a wheel strap ratchet to a deck anchor. A vertical measuring line rises from the ground to the roof of the highest car with a horizontal cap line at the top. The straps, ratchets and the height line are highlighted in Electric Blue.

## Item pictograms (19 images, 1:1) — file name = template key

Zone 1 · In cab, engine running

- `air_brakes.png` (critical) — > Same style. Two truck air-brake dash knobs side by side, one round yellow-shaped knob outlined in ink and one octagonal knob, both pulled out, above a small round air-pressure gauge with a needle in the upper range. Knobs and gauge needle in Electric Blue.
- `parking_brake.png` (critical) — > Same style. A truck with trailer seen from the side, stationary on a gentle slope, wheels blocked by two wheel chocks, a small parking-brake symbol (circle with a P shape rendered as a plain shape, not a letter) above the cab. The wheel chocks are Electric Blue.
- `steering.png` (critical) — > Same style. A truck steering wheel seen straight on with two small curved motion marks on each side of the rim showing a small wiggle. The rim is Electric Blue.
- `cab_controls.png` — > Same style. A 2×3 grid of simple cab items: a horn symbol, a windshield wiper on glass, a side mirror, a windshield with a small crack line, a round gauge, a seat belt buckle. Only the crack line and the buckle are Electric Blue.
- `emergency_kit.png` — > Same style. An open emergency kit box with a fire extinguisher, three reflective triangles standing in a row, and a spare fuse card. The three triangles are Electric Blue.

Zone 2 · Front & engine bay

- `fluids_leaks.png` — > Same style. A truck seen from the front with the hood open; below the engine on the ground, a single drip forming a small puddle. The drip and puddle are Electric Blue.
- `belts_battery.png` — > Same style. Close view inside an engine bay: a serpentine belt on three pulleys, a coolant hose with a clamp, and a battery with two terminals. The belt is Electric Blue.

Zone 3 · Walk-around

- `lights_reflectors.png` — > Same style. Rear view of a car-carrier trailer at dusk: two round tail lamps, two turn lamps, a row of small marker lights along the top edge, and diagonal red-and-white conspicuity tape drawn as alternating hatched blocks along the bottom edge. The tail lamps are Electric Blue; the tape stays ink hatching.
- `tires.png` — > Same style. One truck tire in three-quarter view with a tread-depth gauge tool inserted into a groove; beside it a small tire-pressure gauge. The gauge tool is Electric Blue.
- `wheels_rims.png` — > Same style. A truck wheel seen straight on: rim, ten lug nuts around the hub, and the round hub cap with a small oil-level window. Two of the lug nuts and the hub window are Electric Blue.
- `brakes_running_gear.png` (critical) — > Same style. Underside detail of a truck axle: a brake chamber (round can) with its push rod, a slack adjuster arm, and a coiled air line with a hose. The slack adjuster and the push rod are Electric Blue.
- `suspension_frame.png` — > Same style. Side detail of a truck rear axle: an air-bag suspension bellows between the axle and the frame rail, a shock absorber, and the frame rail above. The air bag is Electric Blue.
- `coupling.png` (critical) — > Same style. Side detail of a fifth wheel with the kingpin locked in the jaws, and beside it two glad-hand air couplers joined with their coiled hoses. The fifth-wheel jaws and the glad hands are Electric Blue.

Zone 4 · Decks & hydraulics

- `hydraulics.png` (critical) — > Same style. One hydraulic cylinder on a car-carrier trailer post, extended, with its hose and a small control lever bank. The cylinder is Electric Blue.
- `deck_locks.png` (critical) — > Same style. Detail of a car-carrier deck edge: a deck pin through a post with its safety clip, a ramp latch, and a skid latch. The pin and safety clip are Electric Blue.
- `deck_access.png` — > Same style. Side view of the trailer headramp with runways, a ladder up the side, a grab handle, and non-skid surface drawn as fine dots on the runway. The ladder and grab handle are Electric Blue.

Zone 5 · Load securement & height

- `tiedown_gear.png` (critical) — > Same style. A wheel strap over a car tire, running to a ratchet and an anchor point on the deck track. The ratchet is Electric Blue.
- `vehicles_secured.png` (critical) — > Same style. Side view of two cars on a trailer deck, each with straps on all visible wheels. A small check mark shape (a plain tick, not text) above each car. The straps are Electric Blue.
- `height_clearance.png` (critical) — > Same style. Side view of a loaded car hauler with a low bridge outline above it. A vertical measuring line from the ground to the highest car roof, and a horizontal clearance bar just above. The measuring line is Electric Blue.

## Status marks (4 images, 1:1)

- `status_pass.png` — > Same style. A plain bold check mark inside a circle. Ink outline, Electric Blue check.
- `status_defect.png` — > Same style. A wrench crossed over a small warning triangle inside a circle. Ink only, no blue.
- `status_critical.png` — > Same style. A hand held up in a stop gesture inside an octagon. Ink outline, octagon filled light grey, no blue.
- `status_photo_required.png` — > Same style. A phone held upright with a camera lens and a small shutter mark, pointing at a tire. The shutter mark is Electric Blue.

## Wiring notes for the app (when the kit exists)

- Store under `apps/mobile/assets/pti/`, names = template keys; add the same "assets must render" invariant the inspection frames have and a sha256-distinctness guard so a byte-copied placeholder fails the build.
- Zone heroes render at the top of each zone step; item pictograms render at 96 px left of the item label; status marks replace text-only outcome badges.
- Keep labels bilingual-ready: the pictogram carries the meaning, the label is secondary.
