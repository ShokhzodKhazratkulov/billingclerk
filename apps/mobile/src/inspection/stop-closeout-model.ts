/**
 * The Stop Closeout summary — what the driver is about to assert, and whose
 * word each line is on.
 *
 * ZERO server imports and ZERO durable-store imports (C-8). Every input is
 * injected and every line names its own source, because this screen's sentences
 * survive onto a bill of lading and are read later as a record of what was
 * true at the stop.
 *
 * The rule that shapes the whole file: server truth, this device's truth, and
 * the office's releases are three different facts and are never summed. A
 * single "9 of 9 processed" would let the app claim a confirmation it does not
 * have, and a clean claim made from an absence of local data would assert a car
 * was undamaged when this phone simply never saw it.
 */
import { formatMoneyExact } from '@/domain/format';
import { missingAnglesFromDetail, refusalCopyFor } from '@/domain/refusal';
import {
  stopAccountability,
  stopCloseoutLabel,
  type StopAccountability,
} from '@/domain/stop';
import type { Cents, InspectionPhase, MobileLoad } from '@/domain/types';
import { isVehicleSigned, isVehicleWaived } from '@/domain/vehicle-progress';
import type { ExceptionTone } from '@/design/capacity-contract';
import {
  STOP_WORKSPACE_COPY,
  stopAccountabilitySentence,
  stopBlockers,
  type StopBlocker,
} from '@/screens/stop-workspace-contract';

/**
 * Marks recorded on THIS device, in the shape `conditionSummaryForLoad`
 * returns. Declared structurally rather than imported so this module keeps no
 * path at all into the durable store — which is also what lets the node tests
 * run it with no native mocks (C-35).
 */
export interface CloseoutConditionSummary {
  marks: number;
  vehiclesWithMarks: number;
}

/**
 * What this build knows about the COD gate.
 *
 * Three states, not a boolean, and `unknown` is the important one. Whether a
 * COD report exists is a SERVER fact fetched by its own query; a phone with no
 * signal cannot answer it. Collapsing `unknown` into `owed` would disable the
 * one action a driver has, on a stop with no COD problem, every time they are
 * out of coverage. Only `owed` blocks.
 */
export type CodGate = 'unknown' | 'satisfied' | 'owed';

export interface CloseoutRefusal {
  /** The server's own reason string, verbatim off the wire. */
  reason: string | null;
  /** The refusal's `detail` payload, unparsed. */
  detail: unknown;
  /** The server's prose, used whenever this build has no copy for the reason. */
  error: string | null;
}

export interface StopCloseoutInput {
  load: MobileLoad;
  phase: InspectionPhase;
  /** From `locallyAccountedVehicleIds` — vehicles finished on THIS device. */
  locallyAccounted: ReadonlySet<string>;
  conditionSummary: CloseoutConditionSummary;
  /** Live marks per vehicle id, for the per-row counts. */
  markCounts: ReadonlyMap<string, number>;
  cod: CodGate;
  refusal: CloseoutRefusal | null;
  /** "iPhone" or "device", per `platformDeviceName` — INJECTED, same reason
   *  and same shape as `StopWorkspaceInput.deviceName`: importing the native
   *  `Platform` read here would drag it into the node run this module is
   *  asserted in. */
  deviceName: string;
}

export const STOP_CLOSEOUT_COPY = {
  /**
   * What the primary is about to SEND, under the primary.
   *
   * The button is enabled while the summary says "0 of 1 confirmed by the
   * office", which reads as a contradiction until you know that the confirms
   * are queued on this phone and the server re-checks them. That is the
   * sentence (spec: a primary that looks premature explains itself, it does
   * not get disabled for looking premature).
   */
  sendsSaved: (count: number, deviceName: string) =>
    `Sends ${count === 1 ? '1 inspection' : `${count} inspections`} saved on this ${deviceName}`,
  marks: (marks: number, vehicles: number) =>
    `${marks === 1 ? '1 condition mark' : `${marks} condition marks`} on ${
      vehicles === 1 ? '1 vehicle' : `${vehicles} vehicles`
    }`,
  /** The unqualified clean claim — only when THIS device inspected every car. */
  cleanAll: (vehicles: number) =>
    `No condition exceptions recorded for ${
      vehicles === 1 ? 'this vehicle' : `these ${vehicles} vehicles`
    }.`,
  /**
   * The qualified one. Absence of local data is not evidence of cleanliness:
   * a car signed on another device, or before a reinstall, left no marks here
   * because this phone never looked at it.
   */
  cleanOnDevice: (vehicles: number) =>
    `No condition exceptions recorded on this device for ${
      vehicles === 1 ? '1 vehicle' : `${vehicles} vehicles`
    }.`,
  keysNote:
    'Keys, remotes and headrests are recorded at delivery, not at pickup, so this stop makes no claim about them.',
  oneWay:
    'New photos and condition marks for this phase cannot be added after this.',
  otherDevice:
    'This stop was inspected on another device. Connect to complete it.',
  codOwed: 'Report the cash-on-delivery outcome before finishing this stop.',
  codAuthority:
    'The office decides whether the cash is settled; this screen only shows what has been reported.',
  codBlocked: 'Report the cash-on-delivery outcome first.',
  awaiting: (count: number) =>
    count === 1
      ? '1 vehicle still needs inspecting.'
      : `${count} vehicles still need inspecting.`,
  /**
   * The truth when this device's own record is signed but has not reached
   * the office yet — a SYNC fact, not an inspection fact. The server's own
   * `inspection_missing`/`inspection_unsigned` copy ("still needs its
   * inspection") is correct when the car genuinely has not been inspected,
   * and actively false the moment this phone holds a signed session for it:
   * the confirm that raced ahead of the sync pass reads as a missing
   * inspection when it is really an unsent one (M-32).
   */
  signedNotSent: 'Signed on this device, not sent yet — sync to complete',
  queued: (deviceName: string) =>
    `Saved on this ${deviceName} — this stop completes on reconnection.`,
  /**
   * Deliberately not "this load cannot be completed any other way". `POST
   * /api/tma/start`, `POST /api/tma/deliver` and `PUT /api/loads` all reach
   * Delivered with weaker or no per-vehicle checks (owner-accepted), so a
   * sentence claiming this is the only route would be false.
   */
  officeNote: 'The office can also complete this load from the web app.',
} as const;

export interface CloseoutRow {
  id: string;
  title: string;
  subtitle: string | null;
  detail: string | null;
  tone: ExceptionTone;
  /** Exceptions arrive expanded; a clean row is one quiet collapsed line. */
  defaultExpanded: boolean;
  markCount: number;
}

export interface CloseoutCod {
  amount: string;
  /** True only when the server has told us no report exists. */
  blocking: boolean;
  detail: string;
}

export interface CloseoutAction {
  label: string;
  enabled: boolean;
  /** Named whenever the action is disabled. Never a dead grey button. */
  disabledReason: string | null;
  /**
   * What tapping it will send, when this device is holding inspections the
   * office has not confirmed. Null when there is nothing queued to explain,
   * and null while the action is disabled — a button that cannot be pressed
   * sends nothing, and saying otherwise would be the fabricated-signal shape
   * (C-31).
   */
  caption: string | null;
  /**
   * True when this device holds no session for the stop, so `assertStopCloseout`
   * has nothing to write and the confirm has to be sent in the foreground.
   */
  requiresConnectivity: boolean;
}

export interface CloseoutRefusalView {
  headline: string;
  /** Who has to move: the driver, or the phone by itself. */
  audience: 'driver-acts' | 'waiting' | 'unknown';
  missingAngles: string[];
  /** A refusal the driver can push again once they have fixed it. */
  retryable: boolean;
  /**
   * The refusal's own server prose, beneath the headline — never the COD
   * authority sentence (M-36). `null` when the headline already said
   * everything this refusal has to say.
   */
  detail: string | null;
}

export interface StopCloseoutModel {
  accountability: StopAccountability;
  /**
   * The ONE sync sentence this screen says, from
   * `stopAccountabilitySentence` — the same composer the Stop Workspace uses,
   * so the two surfaces cannot word the same two authorities differently.
   *
   * It replaced a three-line summary block that repeated, verbatim, what the
   * progress strip above it and the info banner below it were also saying
   * (D1-1). The two authorities are still separate clauses and are still
   * never summed; they are simply said once.
   */
  accountabilityLine: string;
  conditionLine: string;
  /** True when the clean claim had to be narrowed to this device. */
  conditionIsDeviceScoped: boolean;
  rows: CloseoutRow[];
  blockers: StopBlocker[];
  cod: CloseoutCod | null;
  /** Facts this phase genuinely cannot compute, said out loud rather than drawn. */
  notes: string[];
  action: CloseoutAction;
  refusal: CloseoutRefusalView | null;
}

/**
 * The car, led by the CAR — the same rule and the same words as
 * `stop-workspace-contract.ts`, so a vehicle does not change its name between
 * the manifest and the closeout. By this screen the driver is asserting what
 * they inspected; a row that had lost the year and make and kept six
 * characters of the VIN is the wrong half to keep.
 */
function vehicleTitle(
  vehicleInfo: string | null,
  vehicleColor: string | null
): string {
  const parts = [vehicleInfo?.trim() || null, vehicleColor?.trim() || null].filter(
    (part): part is string => Boolean(part)
  );
  return parts.length > 0
    ? parts.join(' · ')
    : STOP_WORKSPACE_COPY.unknownVehicle;
}

/** "VIN …R10482" — a fragment, drawn as one. Never a bare `VIN <6 chars>`. */
function vehicleVinLine(vinLast6: string | null): string | null {
  const last6 = vinLast6?.trim() || null;
  return last6 ? STOP_WORKSPACE_COPY.vin(last6) : null;
}

/**
 * Whether every car this stop accounts for was inspected on THIS device.
 *
 * The question the clean claim turns on. A vehicle the server confirmed but
 * this phone never touched contributes no marks here, so a clean sentence about
 * it would be an assertion made from an absence of evidence.
 */
function everyAccountedVehicleIsLocal(
  load: MobileLoad,
  phase: InspectionPhase,
  locallyAccounted: ReadonlySet<string>
): boolean {
  if (load.vehicles.length === 0) return locallyAccounted.size > 0;
  return load.vehicles.every((vehicle) => {
    if (isVehicleWaived(vehicle)) return true;
    const accounted =
      isVehicleSigned(load, vehicle.id, phase) || locallyAccounted.has(vehicle.id);
    if (!accounted) return true;
    return locallyAccounted.has(vehicle.id);
  });
}

function conditionLine(
  input: StopCloseoutInput,
  accountability: StopAccountability
): { line: string; deviceScoped: boolean } {
  const { conditionSummary } = input;
  if (conditionSummary.marks > 0) {
    return {
      line: STOP_CLOSEOUT_COPY.marks(
        conditionSummary.marks,
        conditionSummary.vehiclesWithMarks
      ),
      deviceScoped: false,
    };
  }
  // Released cars were never inspected by anyone, so they are not part of a
  // claim about condition either way.
  const claimed = accountability.confirmed + accountability.locallyAccounted;
  const allLocal = everyAccountedVehicleIsLocal(
    input.load,
    input.phase,
    input.locallyAccounted
  );
  return allLocal
    ? { line: STOP_CLOSEOUT_COPY.cleanAll(claimed), deviceScoped: false }
    : { line: STOP_CLOSEOUT_COPY.cleanOnDevice(claimed), deviceScoped: true };
}

function closeoutRows(input: StopCloseoutInput): CloseoutRow[] {
  const { load, phase, locallyAccounted, markCounts } = input;
  if (load.vehicles.length === 0) {
    const marks = markCounts.get(load.id) ?? 0;
    return [
      {
        id: load.id,
        title: vehicleTitle(load.vehicleInfo, null),
        subtitle: vehicleVinLine(load.vinLast6),
        detail: null,
        tone: marks > 0 ? 'warning' : 'clean',
        defaultExpanded: marks > 0,
        markCount: marks,
      },
    ];
  }

  const rows = load.vehicles.map((vehicle): CloseoutRow => {
    const marks = markCounts.get(vehicle.id) ?? 0;
    const exception = vehicle.exception ?? null;
    const waived = isVehicleWaived(vehicle);
    const accounted =
      isVehicleSigned(load, vehicle.id, phase) || locallyAccounted.has(vehicle.id);
    const tone: ExceptionTone = waived
      ? 'info'
      : exception
        ? 'danger'
        : !accounted
          ? 'warning'
          : marks > 0
            ? 'warning'
            : 'clean';
    const detail = waived
      ? (exception?.waiveReason?.trim() ?? exception?.summary ?? null)
      : exception
        ? exception.summary
        : marks > 0
          ? STOP_CLOSEOUT_COPY.marks(marks, 1)
          : null;
    return {
      id: vehicle.id,
      title: vehicleTitle(vehicle.vehicleInfo, vehicle.vehicleColor),
      subtitle: vehicleVinLine(vehicle.vinLast6),
      detail,
      tone,
      defaultExpanded: tone !== 'clean' && detail !== null,
      markCount: marks,
    };
  });

  // Exceptions first and expanded; the clean cars collapse under them. A
  // nine-car load where one has damage must not bury it eighth.
  const weight: Record<ExceptionTone, number> = {
    danger: 0,
    warning: 1,
    info: 2,
    clean: 3,
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) =>
      weight[a.row.tone] === weight[b.row.tone]
        ? a.index - b.index
        : weight[a.row.tone] - weight[b.row.tone]
    )
    .map((entry) => entry.row);
}

function closeoutCod(load: MobileLoad, gate: CodGate, phase: InspectionPhase): CloseoutCod | null {
  if (!load.isCod || phase !== (load.collectionStage ?? "Delivery")) return null;
  return {
    amount: formatMoneyExact(load.codAmountCents as Cents | null),
    blocking: gate === 'owed',
    detail:
      gate === 'owed'
        ? `${STOP_CLOSEOUT_COPY.codOwed} ${STOP_CLOSEOUT_COPY.codAuthority}`
        : STOP_CLOSEOUT_COPY.codAuthority,
  };
}

const RETRYABLE_REFUSALS = new Set([
  'inspection_missing',
  'inspection_unsigned',
  'insufficient_evidence',
  'cod_unresolved',
]);

// The two reasons the server raises for "a vehicle still owes evidence" —
// which is exactly the claim that goes false the moment this device already
// holds a signed, unsynced session for every car it is accounting for. A
// refusal naming either of these while this phone's own count shows nothing
// left awaiting is not "not inspected"; it is "not synced yet" (M-32).
const SYNC_PENDING_REFUSALS = new Set(['inspection_missing', 'inspection_unsigned']);

function refusalView(
  refusal: CloseoutRefusal | null,
  accountability: StopAccountability
): CloseoutRefusalView | null {
  if (!refusal || (refusal.reason === null && !refusal.error)) return null;
  // The DETAIL, not just the reason: `invalid_state` names two opposite
  // refusals and only the payload's direction separates them (C-44).
  const known = refusalCopyFor(refusal.reason, refusal.detail);
  // This device's own accounting says nothing is left awaiting, and it holds
  // at least one car locally that has not been confirmed by the office — the
  // refusal is describing a sync gap, not a missing inspection.
  const isSyncPending =
    refusal.reason !== null &&
    SYNC_PENDING_REFUSALS.has(refusal.reason) &&
    accountability.awaiting.length === 0 &&
    accountability.locallyAccounted > 0 &&
    // Full coverage by THIS device's own accounting — `awaiting` alone can be
    // empty because a cached payload already shows a car signed or waived
    // (a claim the server has not accepted), or because a legacy payload
    // carries no vehicle rows at all. Only when every vehicle is either
    // office-confirmed or signed here is the refusal a sync gap.
    accountability.confirmed + accountability.locallyAccounted ===
      accountability.total;
  const headline = isSyncPending
    ? STOP_CLOSEOUT_COPY.signedNotSent
    : // A server that grows a new reason must not make an older binary invent
      // a sentence about it: fall back to the server's own prose, always
      // present.
      (known?.headline ?? refusal.error ?? 'This stop was refused');
  return {
    headline,
    audience: isSyncPending ? 'waiting' : (known?.audience ?? 'unknown'),
    missingAngles: missingAnglesFromDetail(refusal.detail),
    retryable:
      refusal.reason !== null && RETRYABLE_REFUSALS.has(refusal.reason),
    // The refusal's OWN prose, never the COD authority sentence (M-36) — that
    // belongs only inside the COD section, gated on `load.isCod`, which
    // `closeoutCod` already does. Only surfaced when it says something the
    // headline did not already say.
    detail:
      !isSyncPending && known && refusal.error && refusal.error !== headline
        ? refusal.error
        : null,
  };
}

export function stopCloseoutModel(input: StopCloseoutInput): StopCloseoutModel {
  const { load, phase, locallyAccounted } = input;
  const accountability = stopAccountability(load, phase, locallyAccounted);
  const condition = conditionLine(input, accountability);
  const cod = closeoutCod(load, input.cod, phase);

  const notes = [
    // Pickup never assigns keysCount/remotesCount/headrestsCount — the server's
    // Pickup branch leaves them null — so the line is not drawn, and the reason
    // is said instead of silently omitted.
    ...(phase === 'Pickup' ? [STOP_CLOSEOUT_COPY.keysNote] : []),
    STOP_CLOSEOUT_COPY.oneWay,
    STOP_CLOSEOUT_COPY.officeNote,
  ];

  const requiresConnectivity = locallyAccounted.size === 0;
  const awaiting = accountability.awaiting.length;
  const disabledReason =
    awaiting > 0
      ? STOP_CLOSEOUT_COPY.awaiting(awaiting)
      : cod?.blocking
        ? STOP_CLOSEOUT_COPY.codBlocked
        : null;

  const enabled = disabledReason === null;

  return {
    accountability,
    accountabilityLine: stopAccountabilitySentence(accountability, input.deviceName),
    conditionLine: condition.line,
    conditionIsDeviceScoped: condition.deviceScoped,
    rows: closeoutRows(input),
    blockers: stopBlockers(load, load.loadExceptions ?? []),
    cod,
    notes: requiresConnectivity ? [STOP_CLOSEOUT_COPY.otherDevice, ...notes] : notes,
    action: {
      label: stopCloseoutLabel(phase),
      enabled,
      disabledReason,
      // The office has NOT confirmed everything and this phone is holding the
      // difference: the tap releases those queued confirms and the server
      // re-checks them. Only then is there anything to caption.
      caption:
        enabled &&
        accountability.confirmed < accountability.total &&
        accountability.locallyAccounted > 0
          ? STOP_CLOSEOUT_COPY.sendsSaved(
              accountability.locallyAccounted,
              input.deviceName
            )
          : null,
      requiresConnectivity,
    },
    refusal: refusalView(input.refusal, accountability),
  };
}
