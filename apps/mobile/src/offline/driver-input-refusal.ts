/**
 * A refusal of what the DRIVER TYPED, told apart from a failure to send.
 *
 * ZERO server imports and zero durable-store imports (C-8): types only, so the
 * screens may read this and `apps/mobile`'s node-only vitest can assert all of
 * it. There is no renderer in this package, so a rule left inside the VIN sheet
 * is a rule nothing can test.
 *
 * WHY THIS EXISTS. `validate-vin` carries a value a person read off a car. When
 * the server answers "that is not the VIN of the vehicle you were assigned",
 * nothing about the phone, the radio or the queue has gone wrong — the input is
 * wrong, and the only cure is the driver typing a different one. Modelling that
 * as a durable command failure gave it the whole failure vocabulary: `blocked`
 * with no `nextAttemptAt`, which `claimIntent` refuses forever, which the chain
 * barrier makes every later command on the load wait behind, and which four
 * surfaces draw as "needs attention" beside a Sync button that cannot help
 * (C-72, and measured on prod 2026-09-09).
 *
 * So a refusal named here is RETIRED rather than deferred: the row is
 * superseded, exactly as `amendIntent` supersedes a report a driver corrects.
 * Superseded is the house word for "this generation is finished and the driver
 * will restate it", and every consumer in this package already skips such a row
 * — the summaries, the merged state, the eligibility scan, the retry timer.
 * What survives is the reason, which is what the sheet says back to the driver.
 */
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import { vinRefusalSentence } from '@/domain/refusal';
import type { DriverIntent } from './driver-outbox-types';

/**
 * The refusals that mean "what you typed is wrong", by NAME and by STATUS.
 *
 * Keyed on the REASON, never on one status code. The server's `validate-vin`
 * branch (`src/lib/mobile/workflow-server.ts`) produces THREE refusals and the
 * route (`src/app/api/mobile/v1/loads/[id]/workflow/route.ts`) answers 422 for
 * two of them and 409 for the third. Keying on 422 alone left
 * `vehicle_selection_required` in exactly the permanent block this module
 * exists to remove: the same dead end, one status code sideways
 * (D-2026-0909-8).
 *
 * The status is carried beside each reason for two jobs. It is what
 * `isStrandedInputRefusal` matches against the `http_<status>` an older build
 * wrote onto a row it blocked, and it is what the source guard in
 * `driver-input-refusal.test.ts` compares to the route's own case table, so a
 * server that moves a refusal to another status reddens a test instead of
 * silently restoring the block.
 *
 * `vin_missing` is here even though the driver cannot always fix it: the sheet
 * refuses to submit a VIN `normalizeVin` rejects, so on the wire this reason
 * means the OFFICE has no complete VIN for the vehicle. Retiring is still the
 * right answer, because a command that can never succeed must not sit in the
 * queue pretending it might, and the copy says who to call instead of implying
 * a retype will help.
 *
 * `vehicle_selection_required` is the same shape one level up: the value that
 * is wrong is the VEHICLE the command named, which dispatch removed from the
 * load while this phone was offline. No VIN typed on this device satisfies it,
 * and re-arming the refused row would re-send the withdrawn vehicle id under
 * its original requestId. Retiring re-opens the picker so the next tap names a
 * vehicle the load still has.
 */
export const DRIVER_INPUT_REFUSAL_STATUS: ReadonlyMap<string, number> = new Map([
  ['vin_mismatch', 422],
  ['vin_missing', 422],
  ['vehicle_selection_required', 409],
]);

export const DRIVER_INPUT_REFUSAL_REASONS: ReadonlySet<string> = new Set(
  DRIVER_INPUT_REFUSAL_STATUS.keys()
);

/**
 * Refusals of `validate-vin` this build leaves terminal ON PURPOSE.
 *
 * Empty today, and it is not decoration. The source guard requires every
 * refusal the server's `validate-vin` branch can produce to be either retired
 * here, in `CLEARING_REFUSAL_REASONS`, or named in this list; a reason in none
 * of the three fails the guard rather than inheriting `blocked` with no retry,
 * which is how `vehicle_selection_required` survived the first round of this
 * fix. Putting a name here is a decision someone has to write down and defend.
 */
export const DELIBERATELY_TERMINAL_VIN_REFUSALS: ReadonlySet<string> =
  new Set<string>();

/**
 * The one command in this outbox that carries driver-typed input.
 *
 * Gated on the COMMAND as well as the reason, deliberately. A `vin_mismatch`
 * arriving under `complete` would be a server this build does not understand,
 * and retiring a completion on a reason we cannot place is a strictly worse
 * failure than leaving it blocked.
 */
const INPUT_COMMANDS: ReadonlySet<DriverWorkflowCommand> = new Set(['validate-vin']);

/**
 * The status is the REASON's own, read from the table above.
 *
 * Not "any status": a `vin_mismatch` arriving on a 500 is a server or a proxy
 * this build cannot place, and retiring on it would throw away a command the
 * retry curve would have carried. Matching the reason's recorded status keeps
 * the rule reason-keyed while still refusing a refusal that arrived somewhere
 * it has never arrived from. The source guard fails if the route ever moves
 * one, so this table cannot drift silently.
 */
export function isDriverInputRefusal(input: {
  command: DriverWorkflowCommand | null;
  status: number;
  reason: string | null;
}): boolean {
  if (input.command === null || !INPUT_COMMANDS.has(input.command)) return false;
  if (input.reason === null) return false;
  return DRIVER_INPUT_REFUSAL_STATUS.get(input.reason) === input.status;
}

/**
 * The same rule, asked of a row an OLDER build already blocked.
 *
 * `errorCode` is the only record such a row keeps of the status it took, and
 * `deferIntent`'s caller writes it as `http_<status>`. Any other value
 * (`client_error`, `authentication_required`, `network_unreachable`) is not a
 * refusal about what was typed and must be left exactly as it is, because those
 * rows are revived by their own sweeps rather than retired by this one.
 */
export function isStrandedInputRefusal(input: {
  command: DriverWorkflowCommand | null;
  errorCode: string | null;
  reason: string | null;
}): boolean {
  const status = /^http_(\d{3})$/.exec(input.errorCode ?? '');
  return isDriverInputRefusal({
    command: input.command,
    status: status ? Number(status[1]) : 0,
    reason: input.reason,
  });
}

export interface RetiredVinRefusal {
  reason: string;
  /** The server's own prose, kept as the fallback for a reason we cannot word. */
  error: string | null;
  /** The car the driver said they were standing at, or null on a one-car load. */
  vehicleId: string | null;
}

function vinIntents(intents: readonly DriverIntent[]): DriverIntent[] {
  return intents.filter(
    (intent) =>
      intent.payload.kind === 'workflow' &&
      intent.payload.value.command === 'validate-vin'
  );
}

/**
 * The VIN refusal the driver still has to answer, or null.
 *
 * ORDER-INDEPENDENT by construction, because `createdAt` is millisecond-grain
 * and two enqueues can share one: ANY live `validate-vin` row — queued,
 * syncing, refused-and-retryable, or `done` — means the driver's latest word on
 * this VIN is not a refusal, and nothing is said. Only when every generation
 * has been retired does the newest retired one speak, so a corrected VIN clears
 * the notice the instant it is written rather than when it lands.
 */
export function retiredVinRefusal(
  intents: readonly DriverIntent[]
): RetiredVinRefusal | null {
  const generations = vinIntents(intents);
  if (generations.some((intent) => intent.supersededAt === null)) return null;
  const newest = generations
    .slice()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .pop();
  if (!newest || newest.reason === null) return null;
  if (!DRIVER_INPUT_REFUSAL_REASONS.has(newest.reason)) return null;
  return {
    reason: newest.reason,
    error: newest.error,
    vehicleId:
      newest.payload.kind === 'workflow' ? newest.payload.value.vehicleId : null,
  };
}

/**
 * What the stop workspace and the sheet say about it, inline, or null.
 *
 * The last six comes from the LOAD this phone already holds — the server sends
 * no VIN back with a refusal, and it must not: the point of the sheet is that
 * the expected VIN is not on the screen the driver types into. Resolved through
 * the vehicle the refused command NAMED rather than the load's own mirror,
 * because a two-car load has two answers and naming the wrong car is worse than
 * naming none. Falls back to the load-level value, then to a sentence with no
 * fragment at all.
 *
 * The server's own prose is the last resort, for a reason this build can name
 * but has no sentence for. It is written for whoever is reading a log, so it is
 * never preferred over ours.
 */
export function vinRefusalNotice(
  intents: readonly DriverIntent[],
  vehicles: readonly { id: string; vinLast6: string | null }[],
  loadVinLast6: string | null
): string | null {
  const refusal = retiredVinRefusal(intents);
  if (!refusal) return null;
  const vehicle = refusal.vehicleId
    ? vehicles.find((candidate) => candidate.id === refusal.vehicleId)
    : undefined;
  const last6 = vehicle ? vehicle.vinLast6 : loadVinLast6;
  return vinRefusalSentence(refusal.reason, last6) ?? refusal.error;
}
