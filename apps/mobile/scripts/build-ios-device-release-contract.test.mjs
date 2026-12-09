import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  VERIFY_TIMEOUT_MS,
  installReleaseProvenanceConfig,
  parseDeviceReleaseBuildArgs,
  releaseTestingExportOptionsSource,
  runDeviceReleaseBuild,
} from './build-ios-device-release.mjs';
import {
  RELEASE_RUNTIME_CONTRACT_KEY,
} from './release-runtime-contract.mjs';
import {
  SOURCE_DATAFLOW_CONTRACT,
} from './verify-ios-source-provenance.mjs';

const temporaryDirectories = [];
const SOURCE_REVIEW = {
  sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT,
  sourceSha256: 'a'.repeat(64),
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { force: true, recursive: true })
    )
  );
});

function successfulBuildOptions(overrides = {}) {
  return {
    environment: {},
    installProvenanceConfigImpl: async () => async () => {},
    mkdirImpl: async () => {},
    mobileDirectory: '/workspace/apps/mobile',
    reviewSourcesImpl: async () => SOURCE_REVIEW,
    writeFileImpl: async () => {},
    execFileImpl: async () => ({ stderr: '', stdout: '' }),
    ...overrides,
  };
}

describe('canonical device Release build contract', () => {
  it('exports an automatic production-push release-testing artifact', () => {
    const source = releaseTestingExportOptionsSource();
    assert.match(source, /<key>method<\/key>\s*<string>release-testing<\/string>/);
    assert.match(source, /<key>signingStyle<\/key>\s*<string>automatic<\/string>/);
    assert.match(source, /<key>teamID<\/key>\s*<string>N96KGK7V29<\/string>/);
    assert.doesNotMatch(source, /development/);
  });

  it('embeds disabled runtime modes in the temporary signed Expo config', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-build-contract-test-')
    );
    temporaryDirectories.push(directory);
    await writeFile(
      join(directory, 'app.json'),
      '{"expo":{"extra":{"releaseApiOrigin":"https://www.haulspan.app"}}}'
    );
    const remove = await installReleaseProvenanceConfig(directory);
    const source = await readFile(
      join(directory, 'app.config.cjs'),
      'utf8'
    );
    assert.match(source, new RegExp(RELEASE_RUNTIME_CONTRACT_KEY));
    assert.match(source, /billingclerk-release-runtime-v1/);
    assert.match(source, /"cameraPreview":false/);
    assert.match(source, /"demoMode":false/);
    assert.match(source, /"phase5Qa":false/);
    await remove();
  });

  it('rejects every Expo-supported dynamic config extension', async () => {
    for (const extension of ['ts', 'mts', 'cts', 'mjs', 'cjs', 'js']) {
      const directory = await mkdtemp(
        join(tmpdir(), 'billingclerk-build-contract-test-')
      );
      temporaryDirectories.push(directory);
      await writeFile(
        join(directory, `app.config.${extension}`),
        'export default {};'
      );
      await assert.rejects(
        installReleaseProvenanceConfig(directory),
        (error) => {
          assert.equal(error.code, 'IOS_RELEASE_BUILD_CONFIG');
          assert.match(error.message, new RegExp(`app\\.config\\.${extension}`));
          return true;
        }
      );
    }
  });

  it('uses a unique wrapper-owned DerivedData directory by default', async () => {
    let requestedPrefix;
    const uniquePath = '/tmp/BillingClerkDeviceReleaseDerivedData-unique';
    const result = await runDeviceReleaseBuild(
      successfulBuildOptions({
        mkdtempImpl: async (prefix) => {
          requestedPrefix = prefix;
          return uniquePath;
        },
      })
    );
    assert.match(
      requestedPrefix,
      /BillingClerkDeviceReleaseDerivedData-$/
    );
    assert.equal(result.derivedDataPath, uniquePath);
    assert.match(result.appPath, new RegExp(`^${uniquePath}/`));
  });

  it('cleans wrapper-owned DerivedData after a failed build', async () => {
    const uniquePath = '/tmp/BillingClerkDeviceReleaseDerivedData-failed';
    const removed = [];
    await assert.rejects(
      runDeviceReleaseBuild(
        successfulBuildOptions({
          mkdtempImpl: async () => uniquePath,
          rmImpl: async (path, options) => {
            removed.push({ path, options });
          },
          execFileImpl: async () => {
            throw new Error('xcode failed');
          },
        })
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_BUILD_COMMAND');
        return true;
      }
    );
    assert.deepEqual(removed, [
      {
        path: uniquePath,
        options: { force: true, recursive: true },
      },
    ]);
  });

  it('preserves explicit DerivedData after a failed build', async () => {
    let removed = false;
    await assert.rejects(
      runDeviceReleaseBuild(
        successfulBuildOptions({
          derivedDataPath: '/tmp/explicit-derived-data',
          rmImpl: async () => {
            removed = true;
          },
          execFileImpl: async () => {
            throw new Error('xcode failed');
          },
        })
      )
    );
    assert.equal(removed, false);
  });

  it('keeps the build failure primary when both cleanups fail', async () => {
    const configCleanup = new Error('config cleanup denied');
    const derivedCleanup = new Error('derived cleanup denied');
    await assert.rejects(
      runDeviceReleaseBuild(
        successfulBuildOptions({
          installProvenanceConfigImpl: async () => async () => {
            throw configCleanup;
          },
          mkdtempImpl: async () => '/tmp/wrapper-owned-derived-data',
          rmImpl: async () => {
            throw derivedCleanup;
          },
          execFileImpl: async () => {
            throw new Error('primary xcode failure');
          },
        })
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_BUILD_COMMAND');
        assert.match(error.cause.message, /primary xcode failure/);
        assert.ok(error.cleanupCause instanceof AggregateError);
        assert.deepEqual(error.cleanupCause.errors, [
          configCleanup,
          derivedCleanup,
        ]);
        return true;
      }
    );
  });

  it('rejects source drift that occurs during final verification', async () => {
    let reviewCalls = 0;
    await assert.rejects(
      runDeviceReleaseBuild(
        successfulBuildOptions({
          derivedDataPath: '/tmp/explicit-derived-data',
          reviewSourcesImpl: async () => {
            reviewCalls += 1;
            return reviewCalls < 6
              ? SOURCE_REVIEW
              : {
                  ...SOURCE_REVIEW,
                  sourceSha256: 'b'.repeat(64),
                };
          },
        })
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_CHANGED');
        assert.match(error.message, /final Release verification/);
        return true;
      }
    );
  });

  it('uses exact CLI arguments and a coherent outer verifier budget', () => {
    assert.deepEqual(parseDeviceReleaseBuildArgs([]), { help: false });
    assert.deepEqual(parseDeviceReleaseBuildArgs(['--help']), {
      help: true,
    });
    for (const args of [['--hepl'], ['--help', 'extra'], ['unexpected']]) {
      assert.throws(
        () => parseDeviceReleaseBuildArgs(args),
        (error) => error.code === 'IOS_RELEASE_USAGE'
      );
    }
    assert.ok(VERIFY_TIMEOUT_MS >= 20 * 60_000);
  });
});
