import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmod,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import {
  parseLinuxProcessStat,
  readLinuxProcessTable,
  readUnixProcessTable,
} from './release-process-tree.mjs';

const temporaryDirectories = [];

// Synthetic process output only: no host command lines or environments are read.
function processOutputProgram(rowCount, marker) {
  return `
    const padding = 'x'.repeat(48 * 1024);
    for (let index = 0; index < ${rowCount}; index++) {
      const pid = index + 100;
      process.stdout.write(pid + ' 1 ' + pid + ' fixture ' + padding + '\\n');
    }
    process.stdout.write('9000 1 9000 orphan ${marker}=1\\n');
  `;
}

function fixtureRunner(program) {
  return (command, args, options) => {
    assert.equal(command, '/bin/ps');
    assert.deepEqual(args, ['eww', '-axo', 'pid=,ppid=,pgid=,command=']);
    return spawnSync(process.execPath, ['-e', program], { ...options, env: {} });
  };
}

describe('bounded Unix process discovery', () => {
  it('retains a marked orphan after more than 4 MiB of unrelated process output', () => {
    const marker = 'BILLINGCLERK_RELEASE_TREE_large_fixture';
    const program = processOutputProgram(96, marker);
    const oldLimit = spawnSync(process.execPath, ['-e', program], {
      env: {}, maxBuffer: 4 * 1024 * 1024, timeout: 5_000, killSignal: 'SIGKILL',
    });
    assert.equal(oldLimit.error?.code, 'ENOBUFS');
    const rows = readUnixProcessTable(marker, {
      platform: 'darwin', runProcess: fixtureRunner(program),
    });
    assert.equal(rows.size, 97);
    assert.equal(rows.get(100).marked, false);
    assert.deepEqual(rows.get(9000), {
      pid: 9000, parentPid: 1, groupPid: 9000, marked: true,
    });
  });

  it('still refuses overflow rather than treating a partial table as complete', () => {
    assert.throws(() => readUnixProcessTable('marker', {
      platform: 'darwin', runProcess: fixtureRunner(processOutputProgram(384, 'marker')),
    }), cause => cause.code === 'IOS_RELEASE_PROCESS_DISCOVERY' && cause.cause?.code === 'ENOBUFS');
  });
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

async function processFixture(procRoot, pid, stat, environment = '') {
  const directory = join(procRoot, String(pid));
  await mkdir(directory);
  await writeFile(join(directory, 'stat'), stat);
  if (environment !== null) {
    await writeFile(join(directory, 'environ'), environment);
  }
}

describe('Linux process discovery', () => {
  it('parses state, parent, and group after a command containing parentheses', () => {
    assert.deepEqual(
      parseLinuxProcessStat('321 (worker ) nested) Z 12 321 321 0'),
      { state: 'Z', parentPid: 12, groupPid: 321 }
    );
  });

  it('finds exact environment markers without a full ps environment dump', async () => {
    const procRoot = await mkdtemp(join(tmpdir(), 'billingclerk-proc-'));
    temporaryDirectories.push(procRoot);
    const marker = 'BILLINGCLERK_RELEASE_TREE_fixture';
    await Promise.all([
      processFixture(
        procRoot,
        100,
        '100 (root) S 1 100 100 0',
        `PATH=/usr/bin\0${marker}=1\0`
      ),
      processFixture(
        procRoot,
        101,
        '101 (child) S 100 101 101 0',
        `PATH=/usr/bin\0NOT_${marker}=1\0`
      ),
      processFixture(
        procRoot,
        102,
        '102 (orphan) S 1 102 102 0', `${marker}=1\0`
      ),
      processFixture(procRoot, 103, '103 (exited) Z 1 103 103 0', null),
      processFixture(procRoot, 104, '104 (private) S 1 104 104 0', ''),
    ]);
    const deniedEnvironment = join(procRoot, '104', 'environ');
    await chmod(deniedEnvironment, 0o000);
    await assert.rejects(readFile(deniedEnvironment), { code: 'EACCES' });

    const rows = readLinuxProcessTable(marker, {
      procRoot,
      uid: process.getuid(),
    });

    assert.deepEqual(rows.get(100), {
      pid: 100,
      parentPid: 1,
      groupPid: 100,
      marked: true,
    });
    assert.equal(rows.get(101).marked, false);
    assert.equal(rows.get(102).marked, true);
    assert.equal(rows.get(103).marked, false);
    assert.equal(rows.get(104).marked, false);
  });

  it('fails closed when owned process metadata is malformed', async () => {
    const procRoot = await mkdtemp(join(tmpdir(), 'billingclerk-proc-'));
    temporaryDirectories.push(procRoot);
    await processFixture(procRoot, 100, 'malformed', '');

    assert.throws(
      () => readLinuxProcessTable('marker', {
        procRoot,
        uid: process.getuid(),
      }),
      { code: 'IOS_RELEASE_PROCESS_DISCOVERY' }
    );
  });
});
