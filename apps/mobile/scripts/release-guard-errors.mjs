import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';

import {
  getExternalSignalInterruption,
  registerExternalSignalCleanup,
  waitForExternalSignalInterruption,
} from './release-guard-signals.mjs';
import {
  PROCESS_KILL_CONFIRMATION_MS,
  PROCESS_MARKER_PREFIX,
  PROCESS_TERMINATION_GRACE_MS,
  childEnvironment,
  settleWithin,
  terminateProcessTree,
  validPid,
} from './release-process-tree.mjs';

export const LOCAL_COMMAND_TIMEOUT_MS = 30_000;
const DIAGNOSTIC_OUTPUT_LIMIT = 512;

export {
  PROCESS_TERMINATION_GRACE_MS,
  PROCESS_KILL_CONFIRMATION_MS,
} from './release-process-tree.mjs';

export class ReleaseGuardError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'ReleaseGuardError';
    this.code = code;
  }
}
export function releaseError(code, message, cause) {
  const options = cause === undefined ? undefined : { cause };
  return new ReleaseGuardError(code, message, options);
}
export function formatErrorChain(error) {
  const messages = [];
  const seen = new Set();
  let current = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      const code = typeof current.code === 'string' && current.code
        ? `[${current.code}] `
        : '';
      const exit = Number.isInteger(current.code)
        ? ` [exit ${current.code}]`
        : '';
      const signal = typeof current.signal === 'string' && current.signal
        ? ` [signal ${current.signal}]`
        : '';
      const output = ['stderr', 'stdout']
        .map((stream) => {
          const rendered = renderDiagnosticOutput(current[stream]);
          return rendered ? `\n  ${stream}: ${rendered}` : '';
        })
        .join('');
      const cleanup = current.cleanupCause instanceof Error
        ? `\n  cleanup failed: ${renderDiagnosticOutput(current.cleanupCause.message)}`
        : '';
      const message = renderDiagnosticOutput(current.message);
      messages.push(`${code}${message}${exit}${signal}${output}${cleanup}`);
      current = current.cause;
    } else {
      messages.push(renderDiagnosticOutput(current));
      break;
    }
  }
  return messages.join('\n  caused by: ');
}
function renderDiagnosticOutput(value) {
  if (value === undefined || value === null) return '';
  const inputLimit = DIAGNOSTIC_OUTPUT_LIMIT * 4;
  const raw = Buffer.isBuffer(value)
    ? value.subarray(0, inputLimit + 1).toString('utf8')
    : String(value).slice(0, inputLimit + 1);
  const inputTruncated = raw.length > inputLimit;
  const source = raw.slice(0, inputLimit);
  const redacted = source
    .replace(/((?:proxy-)?authorization:\s*)(?:bearer|basic)\s+\S+/gi, '$1[redacted]')
    .replace(
      /((?:set-cookie|cookie|authorization|[a-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)[a-z0-9_-]*)\s*[:=]\s*)("[^"]*"|'[^']*'|[^,\s;]+)/gi,
      '$1[redacted]'
    )
    .replace(
      /("?(?:set-cookie|cookie|authorization|[a-z0-9_-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)[a-z0-9_-]*)"?\s*:\s*)"[^"]*"/gi,
      '$1"[redacted]"'
    )
    .replace(/([?&](?:code|state)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/-----BEGIN[\s\S]*?-----END [^-]+-----/g, '[redacted PEM]')
    .replace(/[A-Za-z0-9+_=.-]{48,}/g, '[redacted]')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (!inputTruncated && redacted.length <= DIAGNOSTIC_OUTPUT_LIMIT) return redacted;
  return `${redacted.slice(0, DIAGNOSTIC_OUTPUT_LIMIT)}…[truncated]`;
}
export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(value, code, message) {
  try {
    return JSON.parse(value);
  } catch (cause) {
    throw releaseError(code, message, cause);
  }
}
export function execFileWithChild(command, args, options) {
  const { encoding = 'utf8', maxBuffer = 1024 * 1024, ...spawnOptions } =
    options;
  let child;
  let spawnCause;
  let bufferCause;
  const stdoutChunks = [];
  const stderrChunks = [];
  let stdoutLength = 0;
  let stderrLength = 0;
  const promise = new Promise((resolveInvocation, rejectInvocation) => {
    child = spawn(command, args, {
      ...spawnOptions, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const capture = (stream, chunks, streamName) => {
      stream.on('data', (chunk) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (streamName === 'stdout') stdoutLength += bytes.length;
        else stderrLength += bytes.length;
        if (!bufferCause && (stdoutLength > maxBuffer || stderrLength > maxBuffer)) {
          bufferCause = Object.assign(new RangeError(
            `${streamName} exceeded maxBuffer.`
          ), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
          rejectInvocation(bufferCause);
          return;
        }
        if (!bufferCause) chunks.push(bytes);
      });
    };
    capture(child.stdout, stdoutChunks, 'stdout');
    capture(child.stderr, stderrChunks, 'stderr');
    child.once('error', (cause) => {
      spawnCause = cause;
      rejectInvocation(cause);
    });
    child.once('close', (code, signal) => {
      const stdoutBuffer = Buffer.concat(stdoutChunks);
      const stderrBuffer = Buffer.concat(stderrChunks);
      const stdout =
        encoding === 'buffer' ? stdoutBuffer : stdoutBuffer.toString(encoding);
      const stderr =
        encoding === 'buffer' ? stderrBuffer : stderrBuffer.toString(encoding);
      if (spawnCause || bufferCause) return;
      if (code !== 0) {
        const cause = Object.assign(
          new Error(`${command} exited unsuccessfully.`),
          { code, signal, stdout, stderr }
        );
        rejectInvocation(cause);
        return;
      }
      resolveInvocation({ stdout, stderr });
    });
  });
  return { child, promise };
}
function registerActiveProcessTree(child, options, marker) {
  if (!validPid(child?.pid)) return () => {};
  return registerExternalSignalCleanup(
    () => terminateProcessTree(child, options, marker)
  );
}

async function throwIfExternallyInterrupted(command, cause) {
  const interruption = getExternalSignalInterruption();
  if (!interruption) return;
  await interruption.cleanup;
  const error = releaseError(
    'IOS_RELEASE_INTERRUPTED',
    `${basename(command)} was interrupted by ${interruption.signal}.`,
    cause
  );
  error.signal = interruption.signal;
  throw error;
}
export function preserveOperationError(operationCause, cleanupCause) {
  if (operationCause instanceof Error && cleanupCause !== undefined) {
    try {
      Object.defineProperty(operationCause, 'cleanupCause', {
        configurable: true, value: cleanupCause,
      });
    } catch {}
  }
  return operationCause;
}

export async function runExecFileWithHardTimeout(
  execFileImpl,
  command,
  args,
  {
    cwd,
    encoding = 'utf8',
    env,
    maxBuffer = 1024 * 1024,
    timeoutMs,
    timeoutCode = 'IOS_RELEASE_SUBPROCESS_TIMEOUT',
    timeoutMessage = `${basename(command)} exceeded its ${timeoutMs}ms timeout.`,
    terminationGraceMs = PROCESS_TERMINATION_GRACE_MS,
    killConfirmationMs = PROCESS_KILL_CONFIRMATION_MS,
  }
) {
  await throwIfExternallyInterrupted(command);
  const marker = `${PROCESS_MARKER_PREFIX}${randomUUID().replaceAll('-', '')}`;
  const invocation = execFileImpl(command, args, {
    cwd,
    detached: process.platform !== 'win32',
    encoding,
    env: childEnvironment(env, marker),
    killSignal: 'SIGTERM',
    maxBuffer,
    timeout: timeoutMs + terminationGraceMs + killConfirmationMs,
  });
  const child = invocation?.child;
  const invocationPromise = invocation?.promise ?? invocation;
  const terminationOptions = {
    graceMs: terminationGraceMs,
    confirmationMs: killConfirmationMs,
  };
  const unregisterProcessTree =
    registerActiveProcessTree(child, terminationOptions, marker);
  const settled = Promise.resolve(invocationPromise).then(
    (value) => ({ kind: 'value', value }),
    (cause) => ({ kind: 'error', cause })
  );
  let timer;
  const timeout = new Promise((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), timeoutMs);
  });
  const interrupted = waitForExternalSignalInterruption().then(
    (value) => ({ kind: 'interruption', value })
  );
  try {
    const outcome = await Promise.race([settled, timeout, interrupted]);
    if (outcome.kind === 'interruption') {
      await outcome.value.cleanup;
      await throwIfExternallyInterrupted(command);
    }
    await throwIfExternallyInterrupted(
      command,
      outcome.kind === 'error' ? outcome.cause : undefined
    );
    if (outcome.kind === 'timeout') {
      let terminationCause;
      try {
        await terminateProcessTree(child, terminationOptions, marker);
      } catch (cause) {
        terminationCause = cause;
      }
      if (child) {
        const reaped = await settleWithin(settled, killConfirmationMs);
        if (reaped === null && terminationCause === undefined) {
          terminationCause = releaseError(
            'IOS_RELEASE_SUBPROCESS_TERMINATION',
            'A timed-out subprocess did not close after process-tree termination.'
          );
        }
      }
      await throwIfExternallyInterrupted(command, terminationCause);
      throw releaseError(timeoutCode, timeoutMessage, terminationCause);
    }
    let cleanupCause;
    if (child) {
      try {
        await terminateProcessTree(child, terminationOptions, marker);
      } catch (cause) {
        cleanupCause = cause;
      }
    }
    await throwIfExternallyInterrupted(
      command,
      outcome.kind === 'error' ? outcome.cause : cleanupCause
    );
    if (outcome.kind === 'error') {
      throw preserveOperationError(outcome.cause, cleanupCause);
    }
    if (cleanupCause) throw cleanupCause;
    return outcome.value;
  } finally {
    clearTimeout(timer);
    unregisterProcessTree();
  }
}

export async function commandOutput(
  execFileImpl,
  command,
  args,
  {
    includeStderr = true,
    maxBuffer = 1024 * 1024,
    timeoutMs = LOCAL_COMMAND_TIMEOUT_MS,
    cwd,
  } = {}
) {
  try {
    const result = await runExecFileWithHardTimeout(execFileImpl, command, args, {
      cwd, maxBuffer, timeoutMs,
    });
    return `${result.stdout ?? ''}${
      includeStderr ? (result.stderr ?? '') : ''
    }`.trim();
  } catch (cause) {
    if (cause instanceof ReleaseGuardError) throw cause;
    throw releaseError('IOS_RELEASE_SUBPROCESS_FAILED', `${basename(command)} failed.`, cause);
  }
}
