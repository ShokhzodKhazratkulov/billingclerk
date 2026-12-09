import assert from 'node:assert/strict';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  execFileWithChild,
  formatErrorChain,
} from './release-guard-errors.mjs';
import {
  verifyLiveNativeAuthInChild,
} from './verify-ios-auth-worker.mjs';

const authWorkerPath = fileURLToPath(
  new URL('./verify-ios-auth-worker.mjs', import.meta.url)
);

function outputWorker(envelope, exitCode = 0) {
  return [
    '-e',
    [
      `process.stdout.write(${JSON.stringify(
        `${JSON.stringify(envelope)}\n`
      )});`,
      `process.exitCode=${exitCode};`,
    ].join(''),
  ];
}

describe('isolated native-auth worker', () => {
  it('accepts a valid result envelope from the dedicated process', async () => {
    const result = await verifyLiveNativeAuthInChild({
      timeoutMs: 1_000,
      workerTimeoutMs: 1_000,
      workerArgs: outputWorker({
        ok: true,
        result: {
          authorizationUrl:
            'https://accounts.google.com/o/oauth2/v2/auth',
          proxy: { status: 302 },
        },
      }),
    });
    assert.equal(result.proxy.status, 302);
  });

  it('reconstructs nested worker diagnostics without flattening codes', async () => {
    let received;
    await assert.rejects(
      verifyLiveNativeAuthInChild({
        timeoutMs: 1_000,
        workerTimeoutMs: 1_000,
        workerArgs: outputWorker(
          {
            ok: false,
            error: [
              {
                name: 'ReleaseGuardError',
                code: 'IOS_RELEASE_AUTH_TRANSPORT',
                message: 'Native auth transport failed.',
              },
              {
                name: 'TypeError',
                message: 'fetch failed',
              },
              {
                name: 'Error',
                code: 'UND_ERR_CONNECT_TIMEOUT',
                message: 'Connect Timeout Error',
              },
            ],
          },
          1
        ),
      }),
      (error) => {
        received = error;
        assert.equal(error.code, 'IOS_RELEASE_AUTH_TRANSPORT');
        assert.equal(error.cause?.message, 'fetch failed');
        assert.equal(error.cause?.cause?.code, 'UND_ERR_CONNECT_TIMEOUT');
        return true;
      }
    );
    assert.match(formatErrorChain(received), /UND_ERR_CONNECT_TIMEOUT/);
  });

  it('exits nonzero when the standalone worker reports failure', async () => {
    const invocation = execFileWithChild(
      process.execPath,
      [authWorkerPath],
      {
        detached: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }
    );
    await assert.rejects(invocation.promise, (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stderr, '');
      const envelope = JSON.parse(error.stdout);
      assert.equal(envelope.ok, false);
      assert.equal(
        envelope.error[0].code,
        'IOS_RELEASE_AUTH_WORKER_USAGE'
      );
      return true;
    });
  });

  it('distinguishes malformed worker output from an auth failure', async () => {
    await assert.rejects(
      verifyLiveNativeAuthInChild({
        timeoutMs: 1_000,
        workerTimeoutMs: 1_000,
        workerArgs: [
          '-e',
          "process.stdout.write('not-json');process.exitCode=1;",
        ],
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_WORKER_PROTOCOL');
        assert.equal(
          error.cause?.code,
          'IOS_RELEASE_AUTH_WORKER_PROTOCOL'
        );
        return true;
      }
    );
  });

  it('preserves a worker spawn failure as its nested cause', async () => {
    const spawnCause = Object.assign(
      new Error('spawn worker ENOENT'),
      { code: 'ENOENT' }
    );
    await assert.rejects(
      verifyLiveNativeAuthInChild({
        timeoutMs: 1_000,
        workerTimeoutMs: 1_000,
        execFileImpl: () => ({
          promise: Promise.reject(spawnCause),
        }),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_WORKER_PROCESS');
        assert.equal(error.cause?.code, 'ENOENT');
        return true;
      }
    );
  });

  it('hard-kills a signal-resistant worker with a live interval', async () => {
    let workerPid;
    const execFileImpl = (command, args, options) => {
      const invocation = execFileWithChild(command, args, options);
      workerPid = invocation.child.pid;
      return invocation;
    };
    await assert.rejects(
      verifyLiveNativeAuthInChild({
        timeoutMs: 10_000,
        workerTimeoutMs: 250,
        terminationGraceMs: 50,
        killConfirmationMs: 1_000,
        execFileImpl,
        workerArgs: [
          '-e',
          [
            "process.on('SIGTERM', () => {});",
            'setInterval(() => {}, 1_000);',
          ].join(''),
        ],
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_WORKER_TIMEOUT');
        return true;
      }
    );
    assert.equal(Number.isInteger(workerPid), true);
    assert.throws(
      () => process.kill(workerPid, 0),
      (error) => error?.code === 'ESRCH'
    );
  });
});
