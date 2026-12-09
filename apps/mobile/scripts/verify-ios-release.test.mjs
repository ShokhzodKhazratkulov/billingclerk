import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  DEVICE_RELEASE_BUILD_USAGE,
} from './build-ios-device-release.mjs';
import {
  execFileWithChild,
} from './release-guard-errors.mjs';
import {
  IOS_RELEASE_PREFLIGHT_USAGE,
  parseReleasePreflightArgs,
  runReleasePreflight,
} from './verify-ios-release.mjs';
import {
  parseCodesignArtifactIdentity,
} from './verify-ios-signing.mjs';

const verifierPath = fileURLToPath(
  new URL('./verify-ios-release.mjs', import.meta.url)
);
const buildWrapperPath = fileURLToPath(
  new URL('./build-ios-device-release.sh', import.meta.url)
);
const mobileDirectory = fileURLToPath(new URL('../', import.meta.url));

function validArtifact(cdHash = 'a'.repeat(40)) {
  return {
    bundleId: 'com.billingclerk.ios',
    artifactIdentity: parseCodesignArtifactIdentity(
      [
        'CodeDirectory v=20400 size=39704 flags=0x0(none) hashes=1230+7 location=embedded',
        `CDHash=${cdHash}`,
      ].join('\n')
    ),
  };
}

describe('release preflight orchestration and CLI wiring', () => {
  it('parses an optional exact signing-distribution requirement', () => {
    assert.deepEqual(parseReleasePreflightArgs(['/tmp/Haulspan.app']), {
      appPath: '/tmp/Haulspan.app',
      expectedDistribution: undefined,
    });
    assert.deepEqual(
      parseReleasePreflightArgs([
        '--distribution',
        'release-testing',
        '/tmp/Haulspan.app',
      ]),
      {
        appPath: '/tmp/Haulspan.app',
        expectedDistribution: 'release-testing',
      }
    );
    assert.throws(
      () =>
        parseReleasePreflightArgs([
          '--distribution',
          'unknown',
          '/tmp/Haulspan.app',
        ]),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_USAGE');
        assert.equal(error.message, IOS_RELEASE_PREFLIGHT_USAGE);
        return true;
      }
    );
  });

  it('refuses a valid artifact signed for the wrong distribution', async () => {
    await assert.rejects(
      runReleasePreflight(
        '/tmp/BillingClerk.app',
        { expectedDistribution: 'release-testing' },
        {
          attestImpl: async () => ({
            ...validArtifact(),
            distribution: 'development',
          }),
          originImpl: async () => {
            throw new Error('origin must not run');
          },
          authImpl: async () => {
            throw new Error('auth must not run');
          },
        }
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_DISTRIBUTION');
        assert.match(error.message, /expected release-testing/);
        return true;
      }
    );
  });

  it('brackets final origin inspection with signing attestations', async () => {
    const calls = [];
    const result = await runReleasePreflight(
      '/tmp/BillingClerk.app',
      { fetchImpl: async () => {} },
      {
        attestImpl: async (appPath, options) => {
          calls.push('signing');
          assert.equal(appPath, '/tmp/BillingClerk.app');
          assert.equal(options.execFileImpl, execFileWithChild);
          return validArtifact();
        },
        originImpl: async (appPath, options) => {
          calls.push('origin');
          assert.equal(appPath, '/tmp/BillingClerk.app');
          assert.equal(options.execFileImpl, execFileWithChild);
          return { embeddedOrigin: 'https://www.haulspan.app' };
        },
        authImpl: async (options) => {
          calls.push('auth');
          assert.equal(typeof options.fetchImpl, 'function');
          assert.equal(options.execFileImpl, execFileWithChild);
          return { proxy: { status: 302 } };
        },
      }
    );
    assert.deepEqual(calls, [
      'signing',
      'origin',
      'auth',
      'signing',
      'origin',
      'signing',
    ]);
    assert.equal(result.auth.proxy.status, 302);
  });

  it('rejects valid artifact drift from the initial auth artifact', async () => {
    let activeArtifact = validArtifact();
    let originCalls = 0;
    let signingCalls = 0;
    await assert.rejects(
      runReleasePreflight(
        '/tmp/BillingClerk.app',
        {},
        {
          attestImpl: async () => {
            signingCalls += 1;
            return structuredClone(activeArtifact);
          },
          originImpl: async () => {
            originCalls += 1;
            return {
              embeddedOrigin: 'https://www.haulspan.app',
            };
          },
          authImpl: async () => {
            activeArtifact = validArtifact('b'.repeat(40));
            return { proxy: { status: 302 } };
          },
        }
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ARTIFACT_IDENTITY');
        assert.match(error.message, /while live authentication was running/);
        return true;
      }
    );
    assert.equal(originCalls, 1);
    assert.equal(signingCalls, 2);
  });

  it('rejects a valid A-to-valid B swap during final origin inspection', async () => {
    const artifactA = validArtifact('a'.repeat(40));
    const artifactB = validArtifact('b'.repeat(40));
    let activeArtifact = artifactA;
    let originCalls = 0;
    let signingCalls = 0;
    await assert.rejects(
      runReleasePreflight(
        '/tmp/BillingClerk.app',
        {},
        {
          attestImpl: async () => {
            signingCalls += 1;
            return structuredClone(activeArtifact);
          },
          originImpl: async () => {
            originCalls += 1;
            const evidence = {
              embeddedOrigin: 'https://www.haulspan.app',
            };
            if (originCalls === 2) activeArtifact = artifactB;
            return evidence;
          },
          authImpl: async () => ({ proxy: { status: 302 } }),
        }
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ARTIFACT_IDENTITY');
        assert.match(error.message, /during final origin inspection/);
        return true;
      }
    );
    assert.equal(originCalls, 2);
    assert.equal(signingCalls, 3);
  });

  it('rejects reviewed source changed while live auth was running', async () => {
    let sourceVersion = 1;
    let signingCalls = 0;
    await assert.rejects(
      runReleasePreflight(
        '/tmp/BillingClerk.app',
        {},
        {
          attestImpl: async () => {
            signingCalls += 1;
            return validArtifact();
          },
          originImpl: async () => {
            if (sourceVersion !== 1) {
              throw Object.assign(
                new Error('Reviewed source changed during auth.'),
                { code: 'IOS_RELEASE_ORIGIN_PROVENANCE' }
              );
            }
            return {
              embeddedOrigin: 'https://www.haulspan.app',
            };
          },
          authImpl: async () => {
            sourceVersion = 2;
            return { proxy: { status: 302 } };
          },
        }
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ORIGIN_PROVENANCE');
        return true;
      }
    );
    assert.equal(signingCalls, 2);
  });

  it('uses the isolated auth worker when no in-process auth is injected', async () => {
    const commands = [];
    const result = await runReleasePreflight(
      '/tmp/BillingClerk.app',
      {
        execFileImpl: (command, args) => {
          commands.push({ command, args });
          return {
            promise: Promise.resolve({
              stdout: JSON.stringify({
                ok: true,
                result: {
                  authorizationUrl:
                    'https://accounts.google.com/o/oauth2/v2/auth',
                  proxy: { status: 303 },
                },
              }),
              stderr: '',
            }),
          };
        },
      },
      {
        attestImpl: async () => validArtifact(),
        originImpl: async () => ({
          embeddedOrigin: 'https://www.haulspan.app',
        }),
      }
    );
    assert.equal(commands.length, 1);
    assert.equal(commands[0].command, process.execPath);
    assert.match(commands[0].args[0], /verify-ios-auth-worker\.mjs$/);
    assert.deepEqual(commands[0].args.slice(1), [
      '--timeout-ms',
      '15000',
    ]);
    assert.equal(result.auth.proxy.status, 303);
  });

  it('executes the verifier direct-run usage error path', async () => {
    const invocation = execFileWithChild(
      process.execPath,
      [verifierPath],
      {
        cwd: mobileDirectory,
        detached: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }
    );
    await assert.rejects(invocation.promise, (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /\[IOS_RELEASE_USAGE\]/);
      assert.match(error.stderr, /Usage: npm run verify:ios:release/);
      return true;
    });
  });

  it('executes the verifier usage path through a filesystem symlink', async () => {
    const temporaryDirectory = await mkdtemp(
      join(tmpdir(), 'billingclerk-release-cli-')
    );
    const symlinkPath = join(temporaryDirectory, 'verify-release.mjs');
    try {
      await symlink(verifierPath, symlinkPath);
      const invocation = execFileWithChild(
        process.execPath,
        [symlinkPath],
        {
          cwd: mobileDirectory,
          detached: true,
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        }
      );
      await assert.rejects(invocation.promise, (error) => {
        assert.equal(error.code, 1);
        assert.match(error.stderr, /\[IOS_RELEASE_USAGE\]/);
        return true;
      });
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  });

  it('executes the shell wrapper and Node direct-run help path', async () => {
    const invocation = execFileWithChild(
      buildWrapperPath,
      ['--help'],
      {
        cwd: mobileDirectory,
        detached: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }
    );
    const result = await invocation.promise;
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.trim(), DEVICE_RELEASE_BUILD_USAGE);
  });
});
