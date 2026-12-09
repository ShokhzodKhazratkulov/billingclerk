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
  RELEASE_SOURCE_HASH_ENV,
  installReleaseProvenanceConfig,
  runDeviceReleaseBuild,
  runTimedBuildCommand,
} from './build-ios-device-release.mjs';
import {
  commandOutput,
  execFileWithChild,
  formatErrorChain,
  preserveOperationError,
  releaseError,
  runExecFileWithHardTimeout,
} from './release-guard-errors.mjs';
import {
  RELEASE_SOURCE_HASH_KEY,
  SOURCE_DATAFLOW_CONTRACT,
} from './verify-ios-source-provenance.mjs';
import { RELEASE_UNSAFE_PUBLIC_ENV } from './release-runtime-contract.mjs';
import {
  processGroupIsGone,
  processIsGone,
} from './test-process-observation.mjs';

const temporaryDirectories = [];
const SOURCE_HASH = 'a'.repeat(64);
const SOURCE_REVIEW = {
  sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT,
  sourceSha256: SOURCE_HASH,
};

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

const stubbornProcessTreeSource = `
  const { spawn } = require('node:child_process');
  process.on('SIGTERM', () => {});
  const descendant = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { detached: true, stdio: 'ignore' }
  );
  process.stdout.write(String(descendant.pid));
  setInterval(() => {}, 1000);
`;

const orphaningProcessSource = (exitCode) => `
  const { spawn } = require('node:child_process');
  const descendant = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    { detached: true, stdio: 'ignore' }
  );
  descendant.unref();
  process.stdout.write(String(descendant.pid));
  process.exitCode = ${exitCode};
`;

function killProcessAndGroup(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch (cause) {
      if (cause.code !== 'ESRCH') throw cause;
    }
  }
}

async function waitForJsonFile(path, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (cause) {
      if (cause.code !== 'ENOENT' && !(cause instanceof SyntaxError)) {
        throw cause;
      }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`Timed out waiting for ${path}.`);
}

async function assertStubbornProcessTreeKilled(run, expectedCode) {
  let spawnedChild;
  let descendantPid;
  let descendantPidText = '';
  const execFileImpl = (command, args, options) => {
    const invocation = execFileWithChild(command, args, options);
    spawnedChild = invocation.child;
    spawnedChild.stdout.on('data', (chunk) => {
      descendantPidText += chunk.toString();
    });
    return invocation;
  };
  try {
    await assert.rejects(run(execFileImpl), (error) => {
      assert.equal(error.code, expectedCode);
      return true;
    });
    descendantPid = Number(descendantPidText);
    assert.ok(Number.isInteger(spawnedChild?.pid));
    assert.ok(Number.isInteger(descendantPid));
    assert.equal(processIsGone(spawnedChild.pid), true);
    assert.equal(processIsGone(descendantPid), true);
    assert.equal(processGroupIsGone(spawnedChild.pid), true);
    assert.equal(processGroupIsGone(descendantPid), true);
  } finally {
    killProcessAndGroup(descendantPid);
    killProcessAndGroup(spawnedChild?.pid);
  }
}

async function assertDetachedOrphanKilled(exitCode) {
  let orphanPid;
  try {
    const invocation = runExecFileWithHardTimeout(
      execFileWithChild,
      process.execPath,
      ['-e', orphaningProcessSource(exitCode)],
      { timeoutMs: 5_000 }
    );
    if (exitCode === 0) {
      const result = await invocation;
      orphanPid = Number(result.stdout);
    } else {
      await assert.rejects(invocation, (error) => {
        assert.equal(error.code, exitCode);
        orphanPid = Number(error.stdout);
        return true;
      });
    }
    assert.ok(Number.isInteger(orphanPid));
    assert.equal(processIsGone(orphanPid), true);
    assert.equal(processGroupIsGone(orphanPid), true);
  } finally {
    killProcessAndGroup(orphanPid);
  }
}

describe('deterministic device Release wrapper', () => {
  it('cleans prebuild and Xcode state, bounds every process, then verifies', async () => {
    const calls = [];
    let cleanupCalls = 0;
    let sourceReviewCalls = 0;
    const result = await runDeviceReleaseBuild({
      mobileDirectory: '/workspace/apps/mobile',
      derivedDataPath: '/tmp/BillingClerkDerivedData',
      environment: {
        PATH: '/usr/bin',
        EXPO_PUBLIC_API_ORIGIN: 'https://evil.example',
      },
      reviewSourcesImpl: async () => {
        sourceReviewCalls += 1;
        return SOURCE_REVIEW;
      },
      installProvenanceConfigImpl: async () => async () => {
        cleanupCalls += 1;
      },
      mkdirImpl: async () => {},
      writeFileImpl: async () => {},
      execFileImpl: async (command, args, options) => {
        calls.push({ command, args, options });
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(calls.length, 5);
    assert.deepEqual(calls[0].args.slice(1), [
      'prebuild',
      '--platform',
      'ios',
      '--clean',
    ]);
    assert.deepEqual(calls[1].args.slice(0, 2), ['clean', 'archive']);
    assert.match(calls[1].args.join(' '), /-configuration Release/);
    assert.match(calls[1].args.join(' '), /generic\/platform=iOS/);
    assert.match(calls[1].args.join(' '), /Haulspan\.xcarchive/);
    assert.match(calls[1].args.join(' '), /ARCHS=arm64/);
    assert.match(
      calls[1].args.join(' '),
      /DEVELOPMENT_TEAM=N96KGK7V29/
    );
    assert.equal(calls[2].args[0], '-exportArchive');
    assert.match(calls[2].args.join(' '), /ReleaseTestingExport/);
    assert.deepEqual(calls[3].args.slice(0, 2), ['-x', '-k']);
    assert.match(calls[3].args[2], /ReleaseTestingExport\/Haulspan\.ipa$/);
    assert.match(calls[4].args[0], /verify-ios-release\.mjs$/);
    assert.deepEqual(calls[4].args.slice(1, 3), [
      '--distribution',
      'release-testing',
    ]);
    assert.match(
      calls[4].args[3],
      /ReleaseTestingPayload\/Payload\/Haulspan\.app$/
    );
    for (const call of calls) {
      assert.ok(call.options.timeout > 0);
      assert.equal(call.options.env.EXPO_PUBLIC_API_ORIGIN, undefined);
      assert.equal(
        call.options.env[RELEASE_SOURCE_HASH_ENV],
        SOURCE_HASH
      );
      for (const name of RELEASE_UNSAFE_PUBLIC_ENV) {
        assert.equal(call.options.env[name], 'false');
      }
    }
    assert.equal(sourceReviewCalls, 6);
    assert.equal(cleanupCalls, 1);
    assert.equal(
      result.appPath,
      '/tmp/BillingClerkDerivedData/ReleaseTestingPayload/Payload/Haulspan.app'
    );
  });

  it('installs one temporary Expo config that signs the reviewed source hash', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-build-config-test-')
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
    assert.match(source, new RegExp(RELEASE_SOURCE_HASH_ENV));
    assert.match(source, new RegExp(RELEASE_SOURCE_HASH_KEY));
    assert.match(source, /require\('\.\/app\.json'\)/);
    await remove();
    await assert.rejects(
      readFile(join(directory, 'app.config.cjs')),
      (error) => error.code === 'ENOENT'
    );
  });

  it('refuses to shadow an existing dynamic Expo config', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-build-config-test-')
    );
    temporaryDirectories.push(directory);
    await writeFile(join(directory, 'app.config.ts'), 'export default {};');
    await assert.rejects(
      installReleaseProvenanceConfig(directory),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_BUILD_CONFIG');
        assert.match(error.message, /would override/);
        return true;
      }
    );
  });

  it('rejects a source change during clean prebuild before Xcode runs', async () => {
    const calls = [];
    let reviewCount = 0;
    let cleanupCalls = 0;
    await assert.rejects(
      runDeviceReleaseBuild({
        mobileDirectory: '/workspace/apps/mobile',
        derivedDataPath: '/tmp/BillingClerkDerivedData',
        reviewSourcesImpl: async () => {
          reviewCount += 1;
          return reviewCount === 1
            ? SOURCE_REVIEW
            : { ...SOURCE_REVIEW, sourceSha256: 'b'.repeat(64) };
        },
        installProvenanceConfigImpl: async () => async () => {
          cleanupCalls += 1;
        },
        execFileImpl: async (command, args) => {
          calls.push({ command, args });
          return { stdout: '', stderr: '' };
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_CHANGED');
        assert.match(error.message, /clean Expo prebuild/);
        return true;
      }
    );
    assert.equal(calls.length, 1);
    assert.equal(cleanupCalls, 1);
  });

  it('rejects a source change during Xcode archive before export', async () => {
    const calls = [];
    let reviewCount = 0;
    await assert.rejects(
      runDeviceReleaseBuild({
        mobileDirectory: '/workspace/apps/mobile',
        derivedDataPath: '/tmp/BillingClerkDerivedData',
        reviewSourcesImpl: async () => {
          reviewCount += 1;
          return reviewCount < 3
            ? SOURCE_REVIEW
            : { ...SOURCE_REVIEW, sourceSha256: 'c'.repeat(64) };
        },
        installProvenanceConfigImpl: async () => async () => {},
        execFileImpl: async (command, args) => {
          calls.push({ command, args });
          return { stdout: '', stderr: '' };
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_CHANGED');
        assert.match(error.message, /during Xcode archive/);
        return true;
      }
    );
    assert.equal(calls.length, 2);
    assert.equal(
      calls.some(({ args }) =>
        args.some((argument) =>
          argument.endsWith('verify-ios-release.mjs')
        )
      ),
      false
    );
  });

  it('hard-kills a TERM-resistant build process and its descendant', async () => {
    await assertStubbornProcessTreeKilled(
      (execFileImpl) =>
        runTimedBuildCommand(
          execFileImpl,
          process.execPath,
          ['-e', stubbornProcessTreeSource],
          {
            cwd: '/tmp',
            env: { PATH: process.env.PATH },
            timeoutMs: 500,
          }
        ),
      'IOS_RELEASE_BUILD_TIMEOUT'
    );
  });

  it('hard-kills a TERM-resistant verifier subprocess tree', async () => {
    await assertStubbornProcessTreeKilled(
      (execFileImpl) =>
        commandOutput(
          execFileImpl,
          process.execPath,
          ['-e', stubbornProcessTreeSource],
          { cwd: '/tmp', timeoutMs: 500 }
        ),
      'IOS_RELEASE_SUBPROCESS_TIMEOUT'
    );
  });

  it('cleans a detached orphan after its parent exits successfully', async () => {
    await assertDetachedOrphanKilled(0);
  });

  it('cleans a detached orphan while preserving its parent failure', async () => {
    await assertDetachedOrphanKilled(7);
  });

  it('unwinds build-config cleanup before propagating external SIGTERM', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-signal-cleanup-test-')
    );
    temporaryDirectories.push(directory);
    const pidPath = join(directory, 'pids.json');
    const configPath = join(directory, 'app.config.cjs');
    await writeFile(
      join(directory, 'app.json'),
      '{"expo":{"name":"Signal cleanup test"}}'
    );
    const nestedSource = `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      process.on('SIGTERM', () => {});
      const descendant = spawn(
        process.execPath,
        ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
        { detached: true, stdio: 'ignore' }
      );
      writeFileSync(
        process.argv[1],
        JSON.stringify({ outerPid: process.pid, descendantPid: descendant.pid })
      );
      setInterval(() => {}, 1000);
    `;
    const errorsModuleUrl = new URL(
      './release-guard-errors.mjs',
      import.meta.url
    ).href;
    const buildModuleUrl = new URL(
      './build-ios-device-release.mjs',
      import.meta.url
    ).href;
    const harnessSource = `
      const [buildUrl, errorsUrl, nestedSource, pidPath, mobileDirectory] =
        process.argv.slice(1);
      const { runDeviceReleaseBuild } = await import(buildUrl);
      const { execFileWithChild } = await import(errorsUrl);
      let firstCommand = true;
      const execFileImpl = (command, args, options) => {
        if (!firstCommand) return Promise.resolve({ stdout: '', stderr: '' });
        firstCommand = false;
        return execFileWithChild(
          process.execPath,
          ['-e', nestedSource, pidPath],
          options
        );
      };
      void runDeviceReleaseBuild({
        derivedDataPath: mobileDirectory + '/derived-data',
        environment: { PATH: process.env.PATH },
        execFileImpl,
        mobileDirectory,
        reviewSourcesImpl: async () => ({
          sourceSha256: '${SOURCE_HASH}',
        }),
      }).catch(() => {
        process.exitCode = 1;
      });
    `;
    const harness = execFileWithChild(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        harnessSource,
        buildModuleUrl,
        errorsModuleUrl,
        nestedSource,
        pidPath,
        directory,
      ],
      { encoding: 'utf8', maxBuffer: 1024 * 1024 }
    );
    let pids;
    try {
      pids = await waitForJsonFile(pidPath);
      assert.match(
        await readFile(configPath, 'utf8'),
        new RegExp(RELEASE_SOURCE_HASH_ENV)
      );
      process.kill(harness.child.pid, 'SIGTERM');
      await assert.rejects(harness.promise, (error) => {
        assert.equal(error.signal, 'SIGTERM');
        return true;
      });
      assert.equal(processIsGone(pids.outerPid), true);
      assert.equal(processIsGone(pids.descendantPid), true);
      assert.equal(processGroupIsGone(pids.outerPid), true);
      assert.equal(processGroupIsGone(pids.descendantPid), true);
      await assert.rejects(
        readFile(configPath, 'utf8'),
        (error) => error.code === 'ENOENT'
      );
    } finally {
      killProcessAndGroup(pids?.descendantPid);
      killProcessAndGroup(pids?.outerPid);
      killProcessAndGroup(harness.child.pid);
    }
  });

  it('formats bounded child diagnostics without exposing secrets', () => {
    const commandError = Object.assign(
      new Error(
        'xcodebuild exited unsuccessfully; access_token=message-secret'
      ),
      {
        code: 65,
        signal: 'SIGKILL',
        stderr:
          `codesign: invalid signature Authorization: Bearer top-secret-token\n` +
          'diagnostic '.repeat(100),
        stdout:
          'callback=https://example.test/cb?code=oauth-secret&state=state-secret',
      }
    );
    Object.defineProperty(commandError, 'cleanupCause', {
      value: new Error('cleanup password=hunter2'),
    });
    const wrapper = Object.assign(
      new Error('Release build failed.', { cause: commandError }),
      { code: 'IOS_RELEASE_BUILD_COMMAND' }
    );
    const formatted = formatErrorChain(wrapper);
    assert.match(formatted, /\[exit 65\]/);
    assert.match(formatted, /\[signal SIGKILL\]/);
    assert.match(formatted, /codesign: invalid signature/);
    assert.match(formatted, /\[redacted\]/);
    assert.match(formatted, /\[truncated\]/);
    assert.match(formatted, /cleanup failed:/);
    for (const secret of [
      'top-secret-token',
      'oauth-secret',
      'state-secret',
      'hunter2',
      'message-secret',
    ]) {
      assert.doesNotMatch(formatted, new RegExp(secret));
    }
  });

  it('keeps the operation error primary when cleanup also fails', () => {
    const operationError = new Error('primary xcodebuild failure');
    const cleanupError = releaseError(
      'IOS_RELEASE_SUBPROCESS_TERMINATION',
      'forced cleanup failure'
    );

    assert.equal(
      preserveOperationError(operationError, cleanupError),
      operationError
    );
    assert.equal(operationError.cleanupCause, cleanupError);
  });

  it('preserves the command failure as a diagnostic cause', async () => {
    const commandError = Object.assign(new Error('xcodebuild failed'), {
      code: 65,
    });
    await assert.rejects(
      runTimedBuildCommand(
        async () => {
          throw commandError;
        },
        '/usr/bin/xcodebuild',
        ['build'],
        { cwd: '/tmp', env: {}, timeoutMs: 100 }
      ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_BUILD_COMMAND');
        assert.equal(error.cause, commandError);
        return true;
      }
    );
  });
});
