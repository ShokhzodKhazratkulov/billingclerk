#!/usr/bin/env node

import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { isDirectModule } from './cli-entrypoint.mjs';
import {
  ReleaseGuardError,
  execFileWithChild,
  isRecord,
  releaseError,
  runExecFileWithHardTimeout,
} from './release-guard-errors.mjs';
import { verifyLiveNativeAuth } from './verify-ios-auth.mjs';

const DEFAULT_AUTH_TIMEOUT_MS = 15_000;
const WORKER_EXIT_MARGIN_MS = 2_000;
const workerPath = fileURLToPath(import.meta.url);

function serializeErrorChain(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (
    current !== undefined &&
    current !== null &&
    !seen.has(current) &&
    chain.length < 16
  ) {
    seen.add(current);
    if (current instanceof Error) {
      chain.push({
        name: current.name,
        message: current.message,
        code:
          typeof current.code === 'string' && current.code.length > 0
            ? current.code
            : undefined,
      });
      current = current.cause;
    } else {
      chain.push({ name: 'Error', message: String(current) });
      break;
    }
  }
  return chain;
}

function deserializeErrorChain(chain) {
  if (
    !Array.isArray(chain) ||
    chain.length === 0 ||
    chain.some(
      (item) =>
        !isRecord(item) ||
        typeof item.message !== 'string' ||
        item.message.length === 0
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
      'Native auth worker returned an invalid serialized error.'
    );
  }
  let cause;
  for (const item of [...chain].reverse()) {
    const options = cause === undefined ? undefined : { cause };
    if (
      item.name === 'ReleaseGuardError' &&
      typeof item.code === 'string' &&
      item.code.length > 0
    ) {
      cause = new ReleaseGuardError(item.code, item.message, options);
    } else {
      cause = new Error(item.message, options);
      cause.name =
        typeof item.name === 'string' && item.name.length > 0
          ? item.name
          : 'Error';
      if (typeof item.code === 'string' && item.code.length > 0) {
        cause.code = item.code;
      }
    }
  }
  return cause;
}

function parseWorkerEnvelope(stdout, expectedOk) {
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
      'Native auth worker returned malformed JSON.',
      cause
    );
  }
  if (!isRecord(envelope) || typeof envelope.ok !== 'boolean') {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
      'Native auth worker returned an invalid result envelope.'
    );
  }
  if (envelope.ok !== expectedOk) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
      `Native auth worker returned an ${envelope.ok ? 'success' : 'error'} envelope with the wrong exit status.`
    );
  }
  if (envelope.ok) {
    if (!isRecord(envelope.result)) {
      throw releaseError(
        'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
        'Native auth worker returned an invalid success result.'
      );
    }
    return { result: envelope.result };
  }
  return { error: deserializeErrorChain(envelope.error) };
}

function assertSilentStderr(stderr) {
  if (typeof stderr === 'string' && stderr.trim().length > 0) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
      `Native auth worker wrote unexpected stderr: ${stderr.trim().slice(0, 240)}`
    );
  }
}

export async function verifyLiveNativeAuthInChild({
  timeoutMs = DEFAULT_AUTH_TIMEOUT_MS,
  workerTimeoutMs = timeoutMs + WORKER_EXIT_MARGIN_MS,
  execFileImpl = execFileWithChild,
  workerCommand = process.execPath,
  workerArgs = [workerPath, '--timeout-ms', String(timeoutMs)],
  terminationGraceMs,
  killConfirmationMs,
} = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw releaseError(
      'IOS_RELEASE_AUTH_TIMEOUT',
      'Native auth timeout must be positive.'
    );
  }
  if (!Number.isFinite(workerTimeoutMs) || workerTimeoutMs <= 0) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_TIMEOUT',
      'Native auth worker timeout must be positive.'
    );
  }
  let result;
  try {
    result = await runExecFileWithHardTimeout(
      execFileImpl,
      workerCommand,
      workerArgs,
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
        timeoutMs: workerTimeoutMs,
        timeoutCode: 'IOS_RELEASE_AUTH_WORKER_TIMEOUT',
        timeoutMessage: `Native auth worker exceeded its ${workerTimeoutMs}ms timeout.`,
        terminationGraceMs,
        killConfirmationMs,
      }
    );
  } catch (cause) {
    if (cause instanceof ReleaseGuardError) throw cause;
    if (typeof cause?.stdout === 'string') {
      try {
        assertSilentStderr(cause.stderr);
        const failure = parseWorkerEnvelope(cause.stdout, false);
        throw failure.error;
      } catch (workerCause) {
        if (
          !(
            workerCause instanceof ReleaseGuardError &&
            workerCause.code === 'IOS_RELEASE_AUTH_WORKER_PROTOCOL'
          )
        ) {
          throw workerCause;
        }
        throw releaseError(
          'IOS_RELEASE_AUTH_WORKER_PROTOCOL',
          'Native auth worker exited without a valid failure envelope.',
          workerCause
        );
      }
    }
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_PROCESS',
      'Native auth worker failed before returning a result envelope.',
      cause
    );
  }
  assertSilentStderr(result.stderr);
  return parseWorkerEnvelope(result.stdout, true).result;
}

function parseTimeoutArgument(args) {
  if (
    args.length !== 2 ||
    args[0] !== '--timeout-ms' ||
    !/^[1-9][0-9]*$/.test(args[1])
  ) {
    throw releaseError(
      'IOS_RELEASE_AUTH_WORKER_USAGE',
      'Usage: node verify-ios-auth-worker.mjs --timeout-ms <positive integer>'
    );
  }
  return Number(args[1]);
}

async function writeEnvelopeAndExit(envelope, exitCode) {
  const payload = `${JSON.stringify(envelope)}\n`;
  await new Promise((resolveWrite, rejectWrite) => {
    process.stdout.write(payload, (cause) => {
      if (cause) rejectWrite(cause);
      else resolveWrite();
    });
  });
  process.exit(exitCode);
}

async function main() {
  try {
    const timeoutMs = parseTimeoutArgument(process.argv.slice(2));
    const result = await verifyLiveNativeAuth({ timeoutMs });
    await writeEnvelopeAndExit({ ok: true, result }, 0);
  } catch (cause) {
    await writeEnvelopeAndExit(
      {
        ok: false,
        error: serializeErrorChain(cause),
      },
      1
    );
  }
}

if (isDirectModule(import.meta.url, process.argv[1])) {
  void main();
}
