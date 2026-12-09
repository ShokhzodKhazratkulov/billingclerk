import type { PtiCommand } from './pti-store';

/**
 * Command ordering. Pure and tested standalone, mirroring
 * `inspection/sync-contract.ts`'s `nextEligibleCommand` — the mobile test
 * environment has no renderer, so ordering rules like "photos never race the
 * submission" must be reachable from a plain `vitest run`.
 *
 * THE ORDERING RULE (from the API contract): "Photos upload AFTER the
 * inspection row exists (submit first, then drain photo queue)." A
 * `upload-photo` command is therefore never eligible until the draft's
 * `submit-inspection` command has reached `done` — even if the photo command
 * itself is due for retry.
 */

function isDue(command: PtiCommand, now: Date): boolean {
  return !command.nextAttemptAt || new Date(command.nextAttemptAt) <= now;
}

export function nextEligiblePtiCommand(
  commands: PtiCommand[],
  now: Date
): PtiCommand | null {
  const active = commands
    .filter(
      (command) =>
        (command.status === 'queued' || command.status === 'retryable') &&
        isDue(command, now)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const submit = active.find((command) => command.kind === 'submit-inspection');
  if (submit) return submit;

  // A vacuous `.every()` on zero commands would be true — a photo command
  // must never run before a submit-inspection command EXISTS and is done.
  const submitCommand = commands.find((command) => command.kind === 'submit-inspection');
  if (!submitCommand || submitCommand.status !== 'done') return null;

  return active.find((command) => command.kind === 'upload-photo') ?? null;
}

/**
 * The code a refused PTI submission is REMEMBERED by.
 *
 * `classifySyncFailure` returns an opaque `http_400` for every named 4xx and
 * puts the server's own discriminant in `reason`. A screen can only speak
 * plainly about a refusal it can name — "The last-report review did not match
 * today's answers" versus "the server did not accept this inspection" — so PTI
 * keeps the name when the server sent one, and the status code only when it
 * did not.
 *
 * Narrow on purpose: ONLY an `http_<status>` code is replaced. Every other code
 * the classifier returns (`authentication_required`, `permission_denied`,
 * `client_error`, `network_unreachable`) is already the name of what happened,
 * and `pti-repository.ts`'s 401 sweep matches one of them exactly.
 */
export function ptiFailureCode(
  errorCode: string,
  reason: string | null
): string {
  return reason && /^http_\d+$/.test(errorCode) ? reason : errorCode;
}
