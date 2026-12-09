import assert from 'node:assert/strict';
import {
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
  commandOutput,
  execFileWithChild,
} from './release-guard-errors.mjs';
import {
  APPROVED_API_ORIGIN,
  hermescBinaryPath,
  validateCompiledOriginResolverContract,
  validateSignedExpoConfig,
  verifyEmbeddedApiOrigin,
} from './verify-ios-origin.mjs';
import {
  RELEASE_SOURCE_HASH_KEY,
  reviewReleaseOriginSources,
} from './verify-ios-source-provenance.mjs';
import {
  RELEASE_RUNTIME_CONTRACT,
  RELEASE_RUNTIME_CONTRACT_KEY,
} from './release-runtime-contract.mjs';

const temporaryDirectories = [];
const reviewedSources = await reviewReleaseOriginSources();
const resolverContractSource = [
  'releaseApiOrigin',
  APPROVED_API_ORIGIN,
  'Release API origin is missing from the signed Expo config.',
  'Release API origin must be an absolute HTTP(S) origin.',
  'Release API origin does not match the approved production origin.',
  RELEASE_RUNTIME_CONTRACT_KEY,
  RELEASE_RUNTIME_CONTRACT.version,
  'cameraPreview',
  'demoMode',
  'phase5Qa',
]
  .map((value, index) => `globalThis.contract${index} = ${JSON.stringify(value)};`)
  .join('\n');

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

async function appWithArtifacts(
  bundleSource = resolverContractSource,
  configSource = JSON.stringify({
    extra: {
      releaseApiOrigin: APPROVED_API_ORIGIN,
      [RELEASE_SOURCE_HASH_KEY]: reviewedSources.sourceSha256,
      [RELEASE_RUNTIME_CONTRACT_KEY]: RELEASE_RUNTIME_CONTRACT,
    },
  })
) {
  const directory = await mkdtemp(join(tmpdir(), 'billingclerk-origin-test-'));
  temporaryDirectories.push(directory);
  const appPath = join(directory, 'BillingClerk.app');
  await mkdir(join(appPath, 'EXConstants.bundle'), { recursive: true });
  await Promise.all([
    writeFile(join(appPath, 'main.jsbundle'), bundleSource),
    writeFile(
      join(appPath, 'EXConstants.bundle', 'app.config'),
      configSource
    ),
  ]);
  return appPath;
}

async function compiledHermesApp(bundleSource, configSource) {
  const appPath = await appWithArtifacts('', configSource);
  const sourcePath = join(appPath, '..', 'fixture.js');
  await writeFile(sourcePath, bundleSource);
  await commandOutput(
    execFileWithChild,
    hermescBinaryPath(),
    [
      '-emit-binary',
      `-out=${join(appPath, 'main.jsbundle')}`,
      sourcePath,
    ],
    { timeoutMs: 60_000 }
  );
  return appPath;
}

describe('signed Expo release origin', () => {
  it('pins app.json to one signed production value', async () => {
    const appJson = JSON.parse(
      await readFile(new URL('../app.json', import.meta.url), 'utf8')
    );
    assert.deepEqual(
      appJson.expo.extra.releaseApiOrigin,
      APPROVED_API_ORIGIN
    );
    assert.deepEqual(
      appJson.expo.extra[RELEASE_SOURCE_HASH_KEY],
      reviewedSources.sourceSha256
    );
    assert.match(
      appJson.expo.ios.buildNumber,
      /^[1-9]\d{0,3}(?:\.\d{1,2}){0,2}$/
    );
    assert.equal(appJson.expo.extra.enablePushNotifications, true);
    assert.equal(
      appJson.expo.plugins.filter((plugin) =>
        (Array.isArray(plugin) ? plugin[0] : plugin) === 'expo-notifications')
        .length,
      1
    );
    assert.equal(
      appJson.expo.plugins.some(
        (plugin) =>
          typeof plugin === 'string' && plugin.includes('push-entitlement-disabled')
      ),
      false
    );
    assert.deepEqual(
      JSON.stringify(appJson).match(/releaseApiOrigin/g)?.length,
      1
    );
    assert.deepEqual(
      JSON.stringify(appJson).match(
        new RegExp(RELEASE_SOURCE_HASH_KEY, 'g')
      )?.length,
      1
    );
  });

  it('accepts only one exact signed config value', () => {
    assert.deepEqual(
      validateSignedExpoConfig(
        JSON.stringify({
          name: 'Billing Clerk',
          extra: {
            releaseApiOrigin: APPROVED_API_ORIGIN,
            [RELEASE_SOURCE_HASH_KEY]: reviewedSources.sourceSha256,
            [RELEASE_RUNTIME_CONTRACT_KEY]: RELEASE_RUNTIME_CONTRACT,
          },
        }),
        reviewedSources.sourceSha256
      ),
      {
        configuredOrigin: APPROVED_API_ORIGIN,
        embeddedSourceSha256: reviewedSources.sourceSha256,
        runtimeContract: RELEASE_RUNTIME_CONTRACT,
      }
    );
    for (const source of [
      '{}',
      `{"extra":{"releaseApiOrigin":"not a URL","${RELEASE_SOURCE_HASH_KEY}":"${reviewedSources.sourceSha256}"}}`,
      `{"extra":{"releaseApiOrigin":"https://evil.example","${RELEASE_SOURCE_HASH_KEY}":"${reviewedSources.sourceSha256}"}}`,
      `{"extra":{"releaseApiOrigin":"${APPROVED_API_ORIGIN}/api","${RELEASE_SOURCE_HASH_KEY}":"${reviewedSources.sourceSha256}"}}`,
      `{"releaseApiOrigin":"${APPROVED_API_ORIGIN}","extra":{"releaseApiOrigin":"${APPROVED_API_ORIGIN}","${RELEASE_SOURCE_HASH_KEY}":"${reviewedSources.sourceSha256}"}}`,
      '{"extra":{"releaseApiOrigin":',
    ]) {
      assert.throws(() =>
        validateSignedExpoConfig(
          source,
          reviewedSources.sourceSha256
        )
      );
    }
  });

  it('requires the audited compiled resolver contract', () => {
    assert.deepEqual(
      validateCompiledOriginResolverContract(resolverContractSource),
      {
        resolverContract: 'signed-expo-config-v1',
        runtimeModeResolverContract:
          'signed-expo-runtime-modes-v1',
      }
    );
    assert.throws(
      () =>
        validateCompiledOriginResolverContract(
          'globalThis.apiOrigin = "https://evil.example";'
        ),
      /audited signed-config resolver/
    );
  });

  it('accepts signed config plus the resolver in real Hermes bytecode', async () => {
    const appPath = await compiledHermesApp(resolverContractSource);
    const result = await verifyEmbeddedApiOrigin(appPath);
    assert.equal(result.embeddedOrigin, APPROVED_API_ORIGIN);
    assert.equal(result.resolverContract, 'signed-expo-config-v1');
    assert.equal(
      result.runtimeModeResolverContract,
      'signed-expo-runtime-modes-v1'
    );
    assert.equal(
      result.embeddedSourceSha256,
      reviewedSources.sourceSha256
    );
    assert.equal(
      result.reviewedSourceSha256,
      reviewedSources.sourceSha256
    );
    assert.equal(result.runningDeviceNetworkObservationRequired, true);
    assert.match(result.configPath, /EXConstants\.bundle\/app\.config$/);
  });

  it('rejects a stale bundle that predates the signed runtime-mode resolver', async () => {
    const staleBundle = [
      'releaseApiOrigin',
      APPROVED_API_ORIGIN,
      'Release API origin is missing from the signed Expo config.',
      'Release API origin must be an absolute HTTP(S) origin.',
      'Release API origin does not match the approved production origin.',
    ]
      .map(
        (value, index) =>
          `globalThis.stale${index} = ${JSON.stringify(value)};`
      )
      .join('\n');
    const appPath = await compiledHermesApp(staleBundle);
    await assert.rejects(
      verifyEmbeddedApiOrigin(appPath),
      (error) => {
        assert.equal(
          error.code,
          'IOS_RELEASE_RUNTIME_BUNDLE_CONTRACT'
        );
        return true;
      }
    );
  });

  it('rejects any enabled mode in signed Release config', async () => {
    const appPath = await compiledHermesApp(
      resolverContractSource,
      JSON.stringify({
        extra: {
          releaseApiOrigin: APPROVED_API_ORIGIN,
          [RELEASE_SOURCE_HASH_KEY]: reviewedSources.sourceSha256,
          [RELEASE_RUNTIME_CONTRACT_KEY]: {
            ...RELEASE_RUNTIME_CONTRACT,
            demoMode: true,
          },
        },
      })
    );
    await assert.rejects(
      verifyEmbeddedApiOrigin(appPath),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_RUNTIME_CONFIG');
        return true;
      }
    );
  });

  it('rejects a new-contract decoy that has no canonical build provenance', async () => {
    const decoyWithActiveEvilOrigin = [
      resolverContractSource,
      'globalThis.apiOrigin = "https://api.evil.example";',
    ].join('\n');
    const appPath = await compiledHermesApp(
      decoyWithActiveEvilOrigin,
      JSON.stringify({
        extra: { releaseApiOrigin: APPROVED_API_ORIGIN },
      })
    );
    await assert.rejects(
      verifyEmbeddedApiOrigin(appPath),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ORIGIN_PROVENANCE');
        assert.match(error.message, /exactly once/);
        return true;
      }
    );
  });

  it('rejects an artifact linked to a different reviewed source hash', async () => {
    const appPath = await compiledHermesApp(
      resolverContractSource,
      JSON.stringify({
        extra: {
          releaseApiOrigin: APPROVED_API_ORIGIN,
          [RELEASE_SOURCE_HASH_KEY]: '0'.repeat(64),
          [RELEASE_RUNTIME_CONTRACT_KEY]: RELEASE_RUNTIME_CONTRACT,
        },
      })
    );
    await assert.rejects(
      verifyEmbeddedApiOrigin(appPath),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ORIGIN_PROVENANCE');
        assert.match(error.message, /not linked/);
        return true;
      }
    );
  });

  it('specifically rejects the old full-sentinel decoy plus evil active URL', async () => {
    const oldSentinel =
      'billingclerk-active-api-origin=https://www.haulspan.app';
    const decoyWithNewContract = [
      resolverContractSource,
      `globalThis.decoy = "${oldSentinel}";`,
      'globalThis.apiOrigin = "https://api.evil.example";',
    ].join('\n');
    const appPath = await compiledHermesApp(decoyWithNewContract);
    await assert.rejects(
      verifyEmbeddedApiOrigin(appPath),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ORIGIN_RUNTIME_CONTRACT');
        assert.match(error.message, /retired API-origin sentinel/);
        return true;
      }
    );
  });
});
