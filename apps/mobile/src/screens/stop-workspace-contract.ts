/**
 * What the Stop Workspace DECIDES, separated from what it draws.
 *
 * ZERO SERVER IMPORTS (C-8) and zero durable-store imports: every fact this
 * module needs is INJECTED, which is what makes the screen's whole state
 * machine assertable in node. `apps/mobile` runs vitest with
 * `environment: 'node'` and collects only `*.test.ts`, so a `.tsx` screen
 * cannot be rendered here at all — the A8 lesson applies unchanged: move the
 * decision out rather than bolt on a renderer, and the component is left with
 * no other source for the answer to hard-code.
 *
 * The screen this serves is the driver's answer to "what does this stop still
 * need", and its footer is the EXPLICIT closeout affordance that A9's automatic
 * `closeOutStopIfComplete` was only the common-path stand-in for.
 */
import {
  stopAccountability,
  stopCloseoutLabel,
  type StopAccountability,
} from '@/domain/stop';
import type {
  InspectionPhase,
  MobileLoad,
  MobileLoadException,
  MobileVehicle,
} from '@/domain/types';
import { vehicleAccountability } from '@/domain/vehicle-progress';
import { PHOTO_ANGLES } from '@billingclerk/shared/inspection-shared';
import type { ExceptionTone } from '@/design/capacity-contract';
import {
  STOP_WORKSPACE_COPY,
  stopAccountabilitySentence,
} from './stop-workspace-copy';

// The copy and its two composers moved to `stop-workspace-copy.ts` when this
// file reached the 600-line ceiling. Re-exported so every existing importer —
// the screen, the row, the guard suite — keeps one contract module to read
// from, exactly as `stop-vehicle-row.tsx` kept one screen to guard.
export {
  STOP_WORKSPACE_COPY,
  stopAccountabilitySentence,
  stopIdentityMeta,
} from './stop-workspace-copy';

/** The eight required angles, as a count. Read off the shared list rather than
 *  written as `8`, so a change to the checklist cannot leave this row claiming
 *  a car is fully covered at seven. */
export const REQUIRED_PHOTO_COUNT = PHOTO_ANGLES.length;

/**
 * How one vehicle stands, from the driver's side of the glass.
 *
 * Five states, not four: `onDevice` is split out of `confirmed` deliberately,
 * for the same reason `stopAccountability` refuses to sum them. A car whose
 * evidence is sitting in this phone's outbox has been inspected by the driver
 * and confirmed by nobody, and a row that draws it as done is the visual form
 * of a claim the app cannot support.
 */
export type StopVehicleState =
  | 'confirmed'
  | 'onDevice'
  | 'awaiting'
  | 'reported'
  /** Reported on this phone; dispatch has not been told yet. */
  | 'reportedLocally'
  | 'waived';

export interface StopVehicleRow {
  /** Null only on the legacy manifest that predates per-vehicle rows. */
  vehicleId: string | null;
  /** Position on the manifest, 1-based. Rows render in manifest order. */
  position: number;
  /** The VEHICLE, not its identifier: "2024 BMW X5 · Alpine White". */
  title: string;
  /** The identifier, as meta beneath it: "VIN …R10482". */
  vinLine: string | null;
  /** Spaced digits, so VoiceOver reads the fragment out rather than a word. */
  vinAccessibilityLabel: string | null;
  state: StopVehicleState;
  /** The words beside the colour. Colour never carries the state alone (§4). */
  stateLabel: string;
  tone: ExceptionTone;
  /** Present only when dispatch or the driver said something about this car. */
  detail: string | null;
  markCount: number;
  /** Required angles this device holds for the car, out of `photoTotal`. */
  photoCount: number;
  photoTotal: number;
  /** The coverage sentence, or null on a car nothing has been shot for yet. */
  photoLabel: string | null;
  /**
   * Whether every required angle is captured on this device.
   *
   * This is what decides where a row TAP goes (`stopVehicleEntry`), so it is a
   * claim about the checklist only — never about signing, and never about the
   * office. A covered car still needs odometer, conditions and a signature,
   * which is precisely why the tap has to land on review rather than reopening
   * the camera the driver already finished with.
   */
  photosComplete: boolean;
  /** Whether tapping the row leads anywhere. A finished stop is read-only. */
  actionable: boolean;
}

export interface StopBlocker {
  id: string;
  title: string;
  detail: string;
  tone: ExceptionTone;
}

export type StopPrimaryAction =
  | { kind: 'start'; label: string; vehicleId: string | null }
  | { kind: 'continue'; label: string; vehicleId: string | null }
  | { kind: 'none' };

export interface StopCloseout {
  label: string;
  enabled: boolean;
  /** Named whenever the footer is disabled — never a dead grey button. */
  reason: string | null;
}

export interface StopWorkspaceModel {
  rows: StopVehicleRow[];
  accountability: StopAccountability;
  /**
   * The ONE sync sentence this screen says, from
   * `stopAccountabilitySentence`. Nothing else on the surface — no strip
   * label, no row suffix, no banner — restates it (D1-1).
   */
  accountabilityLine: string;
  /**
   * The trailing header badge, or null.
   *
   * Null on an ordinary open stop: a badge that says "Open" on every stop
   * forever names no exception and is pure decoration (spec §0). Only a
   * terminal stop earns one.
   */
  headerBadge: string | null;
  blockers: StopBlocker[];
  primaryAction: StopPrimaryAction;
  closeout: StopCloseout | null;
  /** `Completed` / `Cancelled`: a read-only summary, never an empty screen. */
  terminal: boolean;
  /**
   * Whether the observed VIN is still owed for this load.
   *
   * Once per LOAD, exactly as the server pins it — `PickupArrived` is the only
   * state from which `validate-vin` transitions. Drawing a per-vehicle identity
   * affordance would promise a check this release cannot enforce.
   *
   * THIS FIELD SHIPPED WITH NO CONSUMER. It was computed here, asserted by its
   * own unit test, and read by nothing: the workspace drew no VIN affordance at
   * all, `openVehicle` went straight to the wizard, and the only dispatcher of
   * `validate-vin` lived on load detail — which `stop-redirect` makes
   * unreachable for a driver in any `work` state, `PickupArrived` included. A
   * green test over an unwired field reads as coverage and is the opposite. The
   * consequence was not cosmetic: the stop was signed and closed out from
   * `PickupArrived`, and the confirm was refused for a step the driver had no
   * way to perform.
   */
  vinRequired: boolean;
}

export interface StopWorkspaceInput {
  load: MobileLoad;
  phase: InspectionPhase;
  /** From `locallyAccountedVehicleIds` — this device's word, kept separate. */
  locallyAccounted: ReadonlySet<string>;
  /**
   * From `locallyReportedVehicleIds` — cars this phone has reported missing and
   * the office has not received yet. Kept separate from the server's exceptions
   * for the same reason and defaulted so a caller with no queue is unchanged.
   */
  locallyReported?: ReadonlySet<string>;
  /**
   * The state this load is in once the intents this phone holds are counted.
   *
   * REQUIRED for `vinRequired` to be honest. Reading `load.workflow.state` alone
   * means a driver who has just captured the VIN — which is now durable, and
   * resolves on the WRITE — is asked for it again on the very next vehicle,
   * because the server has not heard it yet. Defaults to the server's state, so
   * a caller with no queue is unchanged.
   */
  effectiveState?: MobileLoad['workflow']['state'];
  /** Live condition marks per vehicle id, from the durable store. */
  markCounts: ReadonlyMap<string, number>;
  /**
   * Required angles captured per vehicle id, from `photoCoverageByVehicle`.
   *
   * REQUIRED, not defaulted. An absent map would read as "nothing captured" for
   * every car on the manifest, which is silently the pre-fix behaviour: every
   * device tap back into the camera, and the review surface — the only one with
   * the thumbnails, the odometer, the conditions and Finish — unreachable. A
   * default here would let a new caller reintroduce that with a green suite.
   */
  photoCounts: ReadonlyMap<string, number>;
  /**
   * The noun this device's own copy of the evidence is saved on — "iPhone" or
   * "device", per `platformDeviceName`. INJECTED rather than imported, same as
   * every other fact this module needs: `@/lib/platform-copy` reads
   * `Platform.OS`, and importing it here would drag a native module into the
   * node run this file is asserted in.
   */
  deviceName: string;
}

const TERMINAL_STATES = new Set(['Completed', 'Cancelled']);

/**
 * The car, led by the CAR.
 *
 * This used to return `VIN ${last6}` — six characters of a seventeen-character
 * identifier, drawn as though it were the whole thing, as the row's headline
 * on three separate screens. A driver standing at a lot full of cars matches
 * the one in front of them by year/make/model and colour; the VIN fragment is
 * how they double-check, so it is meta (`vehicleVinLine`), not the title.
 */
function vehicleTitle(vehicle: MobileVehicle | null, load: MobileLoad): string {
  const info = (vehicle ? vehicle.vehicleInfo : load.vehicleInfo)?.trim() || null;
  const color = (vehicle ? vehicle.vehicleColor : null)?.trim() || null;
  const parts = [info, color].filter(Boolean);
  return parts.length > 0
    ? parts.join(' · ')
    : STOP_WORKSPACE_COPY.unknownVehicle;
}

function vehicleVinLine(
  vehicle: MobileVehicle | null,
  load: MobileLoad
): string | null {
  const last6 = (vehicle ? vehicle.vinLast6 : load.vinLast6)?.trim() || null;
  return last6 ? STOP_WORKSPACE_COPY.vin(last6) : null;
}

function vehicleVinAccessibilityLabel(
  vehicle: MobileVehicle | null,
  load: MobileLoad
): string | null {
  const last6 = (vehicle ? vehicle.vinLast6 : load.vinLast6)?.trim() || null;
  return last6 ? STOP_WORKSPACE_COPY.vinAccessibility(last6) : null;
}

const STATE_TONE: Record<StopVehicleState, ExceptionTone> = {
  confirmed: 'clean',
  onDevice: 'info',
  // Baseline for "hasn't been inspected yet" — quiet, not amber. Amber is
  // earned by a REAL problem (a rejected or damaged vehicle), never by the
  // ordinary fact that nobody has looked at the car yet (M-33). `rowTone`
  // below upgrades this to `warning` only when the vehicle carries a live
  // exception.
  awaiting: 'info',
  reported: 'danger',
  // WARNING, not danger. The car is a problem, but the thing the driver can act
  // on is that the message has not left the phone — and painting it the same
  // red as a report dispatch has actually received is the visual form of the
  // claim this state exists to avoid making.
  reportedLocally: 'warning',
  waived: 'info',
};

/**
 * `awaiting`'s tone depends on whether the car actually has a problem, not
 * merely on the fact that it has not been inspected yet — see `STATE_TONE`.
 * Every other state's tone is a fixed fact about the state itself.
 */
function rowTone(state: StopVehicleState, hasException: boolean): ExceptionTone {
  return state === 'awaiting' && hasException ? 'warning' : STATE_TONE[state];
}

function stateLabel(state: StopVehicleState): string {
  switch (state) {
    case 'confirmed':
      return STOP_WORKSPACE_COPY.confirmed;
    case 'onDevice':
      return STOP_WORKSPACE_COPY.onDevice;
    case 'awaiting':
      return STOP_WORKSPACE_COPY.awaiting;
    case 'reported':
      return STOP_WORKSPACE_COPY.reported;
    case 'reportedLocally':
      return STOP_WORKSPACE_COPY.reportedOnDevice;
    case 'waived':
      return STOP_WORKSPACE_COPY.released;
  }
}

/**
 * The state of one car, resolved in the order the gate itself resolves it.
 *
 * `waived` is checked FIRST because `vehicleAccountability` does: an office
 * release outranks everything, including a signature. `onDevice` is checked
 * before `reported` because a driver who reported a car missing and then found
 * and inspected it has produced evidence, and the row should say so.
 */
export function stopVehicleState(
  load: MobileLoad,
  vehicle: MobileVehicle,
  phase: InspectionPhase,
  locallyAccounted: ReadonlySet<string>,
  locallyReported: ReadonlySet<string> = new Set()
): StopVehicleState {
  const accountability = vehicleAccountability(
    load,
    vehicle,
    phase,
    locallyReported
  );
  if (accountability.state === 'waived') return 'waived';
  if (accountability.state === 'ready') return 'confirmed';
  if (locallyAccounted.has(vehicle.id)) return 'onDevice';
  if (accountability.state === 'reported') return 'reported';
  if (accountability.state === 'reportedLocally') return 'reportedLocally';
  return 'awaiting';
}

function rowDetail(
  vehicle: MobileVehicle | null,
  state: StopVehicleState
): string | null {
  const exception = vehicle?.exception ?? null;
  if (!exception) return null;
  if (state === 'waived') {
    return exception.waiveReason?.trim() || exception.summary;
  }
  return exception.summary;
}

/**
 * The blockers this stop is carrying, vehicle-level and load-level together.
 *
 * A6 is the reason the load-level half exists: the loads query used to filter
 * `vehicleId: { not: null }`, so a driver whose whole stop was held saw the
 * load refuse to advance with nothing naming why. A waived exception is not a
 * blocker — the office already released it — and is left off rather than drawn
 * as resolved clutter.
 */
export function stopBlockers(
  load: MobileLoad,
  loadExceptions: readonly MobileLoadException[]
): StopBlocker[] {
  const blockers: StopBlocker[] = [];
  for (const exception of loadExceptions) {
    if (exception.waivedAt) continue;
    blockers.push({
      id: exception.id,
      title: exception.code?.trim() || 'Load exception',
      detail: exception.summary,
      tone: 'danger',
    });
  }
  for (const vehicle of load.vehicles) {
    const exception = vehicle.exception ?? null;
    if (!exception || exception.waivedAt) continue;
    blockers.push({
      id: exception.id,
      title: vehicleTitle(vehicle, load),
      detail: exception.summary,
      tone: 'danger',
    });
  }
  return blockers;
}

/**
 * The coverage half of a row, in one place so the legacy manifest cannot drift
 * from the per-vehicle one — they read the same map under different keys, and a
 * second copy of this arithmetic would differ silently the day the checklist
 * changes length.
 */
function photoCoverage(
  photoCounts: ReadonlyMap<string, number>,
  key: string
): Pick<StopVehicleRow, 'photoCount' | 'photoTotal' | 'photoLabel' | 'photosComplete'> {
  // Clamped, not trusted. A stored session predating a checklist change can
  // report more covered angles than the current list has, and an unclamped
  // count would print "9 of 8".
  const photoCount = Math.min(photoCounts.get(key) ?? 0, REQUIRED_PHOTO_COUNT);
  return {
    photoCount,
    photoTotal: REQUIRED_PHOTO_COUNT,
    photoLabel:
      photoCount === 0
        ? null
        : STOP_WORKSPACE_COPY.photos(photoCount, REQUIRED_PHOTO_COUNT),
    photosComplete: photoCount >= REQUIRED_PHOTO_COUNT,
  };
}

export function stopWorkspaceModel(input: StopWorkspaceInput): StopWorkspaceModel {
  const { load, phase, locallyAccounted, markCounts, photoCounts, deviceName } = input;
  const locallyReported = input.locallyReported ?? new Set<string>();
  const terminal = TERMINAL_STATES.has(load.workflow.state);
  const accountability = stopAccountability(load, phase, locallyAccounted);

  const rows: StopVehicleRow[] =
    load.vehicles.length === 0
      ? // The legacy manifest: one implicit car, whose session carries a null
        // vehicleId. `stopAccountability` already reports it under the load, so
        // the row reads its state from those counts rather than from a vehicle
        // row that does not exist.
        [buildLegacyRow(load, accountability, markCounts, photoCounts, terminal)]
      : load.vehicles.map((vehicle, index) => {
          const state = stopVehicleState(
            load,
            vehicle,
            phase,
            locallyAccounted,
            locallyReported
          );
          return {
            vehicleId: vehicle.id,
            position: index + 1,
            title: vehicleTitle(vehicle, load),
            vinLine: vehicleVinLine(vehicle, load),
            vinAccessibilityLabel: vehicleVinAccessibilityLabel(vehicle, load),
            state,
            stateLabel: stateLabel(state),
            tone: rowTone(state, Boolean(vehicle.exception)),
            detail: rowDetail(vehicle, state),
            markCount: markCounts.get(vehicle.id) ?? 0,
            ...photoCoverage(photoCounts, vehicle.id),
            // Every row stays tappable while the stop is live, including a
            // confirmed one — §6.5 forbids forcing manifest order, and a driver
            // re-opening a finished car to check a photo is ordinary.
            actionable: !terminal,
          };
        });

  const primaryAction = resolvePrimaryAction(rows, terminal);

  return {
    rows,
    accountability,
    accountabilityLine: stopAccountabilitySentence(accountability, deviceName),
    headerBadge: terminal ? STOP_WORKSPACE_COPY.doneBadge : null,
    blockers: stopBlockers(load, load.loadExceptions ?? []),
    primaryAction,
    closeout: terminal
      ? null
      : {
          label: stopCloseoutLabel(phase),
          enabled: accountability.awaiting.length === 0,
          reason:
            accountability.awaiting.length === 0
              ? null
              : STOP_WORKSPACE_COPY.closeoutBlocked(accountability.awaiting.length),
        },
    terminal,
    vinRequired: (input.effectiveState ?? load.workflow.state) === 'PickupArrived',
  };
}

function buildLegacyRow(
  load: MobileLoad,
  accountability: StopAccountability,
  markCounts: ReadonlyMap<string, number>,
  photoCounts: ReadonlyMap<string, number>,
  terminal: boolean
): StopVehicleRow {
  const state: StopVehicleState =
    accountability.confirmed > 0
      ? 'confirmed'
      : accountability.locallyAccounted > 0
        ? 'onDevice'
        : 'awaiting';
  const hasException = (load.loadExceptions ?? []).some(
    (exception) => !exception.waivedAt
  );
  return {
    vehicleId: null,
    position: 1,
    title: vehicleTitle(null, load),
    vinLine: vehicleVinLine(null, load),
    vinAccessibilityLabel: vehicleVinAccessibilityLabel(null, load),
    state,
    stateLabel: stateLabel(state),
    tone: rowTone(state, hasException),
    detail: null,
    // The legacy session has no vehicle id, so its marks are reported under the
    // load's own id — the same fallback `locallyAccountedVehicleIds` uses.
    markCount: markCounts.get(load.id) ?? 0,
    // Same key, same reason. A legacy manifest that skipped this would send the
    // one car it has back to the camera forever.
    ...photoCoverage(photoCounts, load.id),
    actionable: !terminal,
  };
}

function resolvePrimaryAction(
  rows: readonly StopVehicleRow[],
  terminal: boolean
): StopPrimaryAction {
  if (terminal) return { kind: 'none' };
  // `reportedLocally` counts exactly as `reported` does. Reporting a car
  // missing is an escalation, not a release — only an office waiver clears the
  // gate — so the car is still owed either way, and a report that has not even
  // reached the office cannot be worth MORE than one that has.
  const next = rows.find(
    (row) =>
      row.state === 'awaiting' ||
      row.state === 'reported' ||
      row.state === 'reportedLocally'
  );
  if (!next) return { kind: 'none' };
  const started = rows.some((row) => row.state !== 'awaiting');
  if (!started) {
    return {
      kind: 'start',
      label: STOP_WORKSPACE_COPY.startFirst,
      vehicleId: next.vehicleId,
    };
  }
  return {
    kind: 'continue',
    label: STOP_WORKSPACE_COPY.continueAt(next.position, rows.length),
    vehicleId: next.vehicleId,
  };
}

/**
 * Where tapping a vehicle goes.
 *
 * STATE-BASED, not device-based-only, and that is the whole fix. The previous
 * version was `isDevice ? 'camera' : 'inspection'`: on a physical iPhone EVERY
 * row tap opened guided capture, so `inspection-screen.tsx` — the only surface
 * carrying the photo thumbnails, the coverage grid, odometer and conditions,
 * and the signature/Finish path (`finishInspection` has no other caller) — was
 * unreachable for a driver, A13 having deliberately removed load detail's entry
 * so there is "one way into a driver's work". The photos saved correctly the
 * whole time; the driver simply never saw them and could not finish the car.
 *
 * So:
 * - not a device (Simulator, where there is no camera at all): review, exactly
 *   as before — this arm is the only reason the owner-contract matrix can drive
 *   this screen, and it is unchanged;
 * - a device, checklist NOT yet covered: the camera, at the owed angle;
 * - a device, all eight required angles captured: REVIEW. The driver's next
 *   step is looking at what they shot and signing for it, and re-opening the
 *   camera they just finished with is what stranded them.
 *
 * A driver who wants to re-shoot a covered angle still can: the review screen
 * owns that entry, which is where a retake belongs — beside the thumbnail of
 * the photo being replaced.
 */
export function stopVehicleEntry(
  isDevice: boolean,
  photosComplete: boolean
): 'camera' | 'inspection' {
  if (!isDevice) return 'inspection';
  return photosComplete ? 'inspection' : 'camera';
}
