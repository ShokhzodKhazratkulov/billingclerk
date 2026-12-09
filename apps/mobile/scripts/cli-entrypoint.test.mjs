import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, it } from 'node:test';

import { isDirectModule } from './cli-entrypoint.mjs';
import {
  DEVICE_RELEASE_BUILD_USAGE,
} from './build-ios-device-release.mjs';
import { execFileWithChild } from './release-guard-errors.mjs';

const temporaryDirectories = [];
const scriptsDirectory = new URL('./', import.meta.url);

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { force: true, recursive: true })
    )
  );
});

describe('symlink-safe CLI entrypoints', () => {
  it('recognizes a direct module invoked through a symlink', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-cli-link-test-')
    );
    temporaryDirectories.push(directory);
    const target = new URL(
      './build-ios-device-release.mjs',
      import.meta.url
    );
    const linkedPath = join(directory, 'linked-release-build.mjs');
    await symlink(target, linkedPath);
    assert.equal(
      isDirectModule(target.href, linkedPath),
      true
    );
    assert.equal(
      isDirectModule(pathToFileURL(linkedPath).href, target.pathname),
      true
    );
  });

  it('runs the canonical shell help path through a symlinked directory', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'billingclerk-cli-link-test-')
    );
    temporaryDirectories.push(directory);
    const linkedScripts = join(directory, 'scripts-link');
    await symlink(scriptsDirectory, linkedScripts);
    const invocation = execFileWithChild(
      join(linkedScripts, 'build-ios-device-release.sh'),
      ['--help'],
      {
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
