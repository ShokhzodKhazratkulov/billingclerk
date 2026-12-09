import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import {
  commandOutput,
  execFileWithChild,
  isRecord,
  parseJson,
  releaseError,
} from './release-guard-errors.mjs';
import {
  RELEASE_SOURCE_HASH_KEY,
  reviewReleaseOriginSources,
} from './verify-ios-source-provenance.mjs';
import {
  RELEASE_RUNTIME_CONTRACT,
  RELEASE_RUNTIME_CONTRACT_KEY,
} from './release-runtime-contract.mjs';

export const APPROVED_API_ORIGIN = 'https://www.haulspan.app';

const HERMES_MAGIC = Buffer.from([
  0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
]);
const EXPO_CONFIG_RELATIVE_PATH = join(
  'EXConstants.bundle',
  'app.config'
);
const LEGACY_ORIGIN_SENTINEL_PREFIX = 'billingclerk-active-api-origin=';
const ORIGIN_RESOLVER_CONTRACT = [
  'releaseApiOrigin',
  APPROVED_API_ORIGIN,
  'Release API origin is missing from the signed Expo config.',
  'Release API origin must be an absolute HTTP(S) origin.',
  'Release API origin does not match the approved production origin.',
];
const RUNTIME_MODE_RESOLVER_CONTRACT = [
  RELEASE_RUNTIME_CONTRACT_KEY,
  RELEASE_RUNTIME_CONTRACT.version,
  'cameraPreview',
  'demoMode',
  'phase5Qa',
];

export function hermescBinaryPath(platform = process.platform) {
  const platformDirectory =
    platform === 'darwin'
      ? 'osx-bin/hermesc'
      : platform === 'linux'
        ? 'linux64-bin/hermesc'
        : platform === 'win32'
          ? 'win64-bin/hermesc.exe'
          : null;
  if (!platformDirectory) {
    throw releaseError(
      'IOS_RELEASE_UNSUPPORTED_HOST',
      `Unsupported Hermes host platform: ${platform}.`
    );
  }
  const moduleRequire = createRequire(import.meta.url);
  const reactNativePackagePath = moduleRequire.resolve(
    'react-native/package.json'
  );
  const reactNativeRequire = createRequire(reactNativePackagePath);
  const hermesCompilerPackagePath = reactNativeRequire.resolve(
    'hermes-compiler/package.json'
  );
  return join(
    dirname(hermesCompilerPackagePath),
    'hermesc',
    platformDirectory
  );
}

export function parseHermesStringTable(bytecodeDump) {
  const tableStart = bytecodeDump.indexOf('Global String Table:');
  if (tableStart < 0) {
    throw releaseError(
      'IOS_RELEASE_HERMES_CONTRACT',
      'hermesc output has no Global String Table.'
    );
  }
  const values = [];
  for (const line of bytecodeDump.slice(tableStart).split('\n').slice(1)) {
    const match = line.match(/^[is]\d+\[[^\]]+\](?: #[^:]+)?: (.*)$/);
    if (match) {
      values.push(match[1]);
      continue;
    }
    if (values.length > 0 && line.trim() === '') break;
  }
  if (values.length === 0) {
    throw releaseError(
      'IOS_RELEASE_HERMES_CONTRACT',
      'hermesc output contains an empty Global String Table.'
    );
  }
  return values;
}

async function bundleContractStrings(
  bundle,
  bundlePath,
  execFileImpl
) {
  if (!bundle.subarray(0, HERMES_MAGIC.length).equals(HERMES_MAGIC)) {
    return bundle.toString('utf8');
  }
  const dump = await commandOutput(
    execFileImpl,
    hermescBinaryPath(),
    ['-b', '-dump-bytecode', bundlePath],
    { maxBuffer: 128 * 1024 * 1024, timeoutMs: 60_000 }
  );
  return parseHermesStringTable(dump);
}

export function validateCompiledOriginResolverContract(contractSource) {
  const contains = Array.isArray(contractSource)
    ? (value) => contractSource.includes(value)
    : (value) => contractSource.includes(value);
  const containsLegacySentinel = Array.isArray(contractSource)
    ? contractSource.some((value) =>
        value.includes(LEGACY_ORIGIN_SENTINEL_PREFIX)
      )
    : contractSource.includes(LEGACY_ORIGIN_SENTINEL_PREFIX);
  if (containsLegacySentinel) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_RUNTIME_CONTRACT',
      'The compiled app still contains the retired API-origin sentinel.'
    );
  }
  if (ORIGIN_RESOLVER_CONTRACT.some((value) => !contains(value))) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_RUNTIME_CONTRACT',
      'The compiled app does not contain the audited signed-config resolver contract.'
    );
  }
  if (
    RUNTIME_MODE_RESOLVER_CONTRACT.some(
      (value) => !contains(value)
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_RUNTIME_BUNDLE_CONTRACT',
      'The compiled app does not contain the reviewed signed runtime-mode resolver.'
    );
  }
  return {
    resolverContract: 'signed-expo-config-v1',
    runtimeModeResolverContract:
      'signed-expo-runtime-modes-v1',
  };
}

export function validateSignedExpoConfig(
  configSource,
  expectedSourceSha256
) {
  if (!/^[a-f0-9]{64}$/.test(expectedSourceSha256)) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_PROVENANCE',
      'Reviewed release-origin source hash is missing or malformed.'
    );
  }
  const keyOccurrences =
    configSource.match(/"releaseApiOrigin"\s*:/g)?.length ?? 0;
  if (keyOccurrences !== 1) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_CONFIG',
      `Signed Expo config must contain releaseApiOrigin exactly once; found ${keyOccurrences}.`
    );
  }
  const provenanceOccurrences =
    configSource.match(
      new RegExp(`"${RELEASE_SOURCE_HASH_KEY}"\\s*:`, 'g')
    )?.length ?? 0;
  if (provenanceOccurrences !== 1) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_PROVENANCE',
      `Signed Expo config must contain ${RELEASE_SOURCE_HASH_KEY} exactly once; found ${provenanceOccurrences}.`
    );
  }
  const runtimeContractOccurrences =
    configSource.match(
      new RegExp(`"${RELEASE_RUNTIME_CONTRACT_KEY}"\\s*:`, 'g')
    )?.length ?? 0;
  if (runtimeContractOccurrences !== 1) {
    throw releaseError(
      'IOS_RELEASE_RUNTIME_CONFIG',
      `Signed Expo config must contain ${RELEASE_RUNTIME_CONTRACT_KEY} exactly once; found ${runtimeContractOccurrences}.`
    );
  }
  const config = parseJson(
    configSource,
    'IOS_RELEASE_ORIGIN_CONFIG',
    'Signed Expo app.config is malformed JSON.'
  );
  const configuredOrigin = isRecord(config) && isRecord(config.extra)
    ? config.extra.releaseApiOrigin
    : undefined;
  const embeddedSourceSha256 =
    isRecord(config) && isRecord(config.extra)
      ? config.extra[RELEASE_SOURCE_HASH_KEY]
      : undefined;
  const runtimeContract =
    isRecord(config) && isRecord(config.extra)
      ? config.extra[RELEASE_RUNTIME_CONTRACT_KEY]
      : undefined;
  if (
    typeof embeddedSourceSha256 !== 'string' ||
    embeddedSourceSha256 !== expectedSourceSha256
  ) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_PROVENANCE',
      'Signed Expo config is not linked to the currently reviewed release-origin sources.'
    );
  }
  if (
    !isRecord(runtimeContract) ||
    Object.keys(runtimeContract).sort().join('\n') !==
      Object.keys(RELEASE_RUNTIME_CONTRACT).sort().join('\n') ||
    Object.entries(RELEASE_RUNTIME_CONTRACT).some(
      ([key, value]) => runtimeContract[key] !== value
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_RUNTIME_CONFIG',
      'Signed Expo config does not contain the canonical disabled Release runtime contract.'
    );
  }
  if (typeof configuredOrigin !== 'string') {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_CONFIG',
      'Signed Expo config has no string releaseApiOrigin.'
    );
  }
  let parsed;
  try {
    parsed = new URL(configuredOrigin);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_CONFIG',
      'Signed Expo releaseApiOrigin is malformed.',
      cause
    );
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== configuredOrigin ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    configuredOrigin !== APPROVED_API_ORIGIN
  ) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_CONFIG',
      'Signed Expo releaseApiOrigin is not the approved production origin.'
    );
  }
  return {
    configuredOrigin,
    embeddedSourceSha256,
    runtimeContract,
  };
}

export async function verifyEmbeddedApiOrigin(
  appPath,
  {
    execFileImpl = execFileWithChild,
    readFileImpl = readFile,
    reviewSourcesImpl = reviewReleaseOriginSources,
    sourceReviewOptions,
  } = {}
) {
  const absoluteAppPath = resolve(appPath);
  if (!absoluteAppPath.endsWith('.app')) {
    throw releaseError(
      'IOS_RELEASE_APP_PATH',
      `Expected an iOS .app bundle, received: ${absoluteAppPath}.`
    );
  }
  const configPath = join(absoluteAppPath, EXPO_CONFIG_RELATIVE_PATH);
  const bundlePath = join(absoluteAppPath, 'main.jsbundle');
  let configSource;
  let bundle;
  const sourceReview = await reviewSourcesImpl(sourceReviewOptions);
  try {
    [configSource, bundle] = await Promise.all([
      readFileImpl(configPath, 'utf8'),
      readFileImpl(bundlePath),
    ]);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_ORIGIN_ARTIFACT',
      'Could not read the signed Expo config and embedded JavaScript bundle.',
      cause
    );
  }
  const {
    configuredOrigin,
    embeddedSourceSha256,
    runtimeContract,
  } =
    validateSignedExpoConfig(
      configSource,
      sourceReview.sourceSha256
    );
  const contractSource = await bundleContractStrings(
    bundle,
    bundlePath,
    execFileImpl
  );
  return {
    appPath: absoluteAppPath,
    bundlePath,
    configPath,
    embeddedOrigin: configuredOrigin,
    embeddedSourceSha256,
    runtimeContract,
    reviewedSourceSha256: sourceReview.sourceSha256,
    sourceDataflowContract: sourceReview.sourceDataflowContract,
    runningDeviceNetworkObservationRequired: true,
    ...validateCompiledOriginResolverContract(contractSource),
  };
}
