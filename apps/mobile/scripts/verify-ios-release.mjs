#!/usr/bin/env node

import { basename } from 'node:path';

import { isDirectModule } from './cli-entrypoint.mjs';
import {
  execFileWithChild,
  formatErrorChain,
  releaseError,
} from './release-guard-errors.mjs';
import {
  verifyLiveNativeAuthInChild,
} from './verify-ios-auth-worker.mjs';
import {
  verifyEmbeddedApiOrigin,
} from './verify-ios-origin.mjs';
import {
  assertSameArtifactIdentity,
  attestDeviceReleaseApp,
} from './verify-ios-signing.mjs';

export const IOS_RELEASE_DISTRIBUTIONS = [
  'development',
  'release-testing',
  'app-store',
];
export const IOS_RELEASE_PREFLIGHT_USAGE =
  'Usage: npm run verify:ios:release -- [--distribution development|release-testing|app-store] /absolute/path/to/Haulspan.app';

export function parseReleasePreflightArgs(args) {
  if (args.length === 1) {
    return { appPath: args[0], expectedDistribution: undefined };
  }
  if (
    args.length === 3 &&
    args[0] === '--distribution' &&
    IOS_RELEASE_DISTRIBUTIONS.includes(args[1])
  ) {
    return { appPath: args[2], expectedDistribution: args[1] };
  }
  throw releaseError('IOS_RELEASE_USAGE', IOS_RELEASE_PREFLIGHT_USAGE);
}

export * from './release-guard-errors.mjs';
export * from './verify-ios-auth.mjs';
export * from './verify-ios-auth-worker.mjs';
export * from './verify-ios-origin.mjs';
export * from './verify-ios-signing.mjs';

export async function runReleasePreflight(
  appPath,
  options = {},
  {
    attestImpl = attestDeviceReleaseApp,
    originImpl = verifyEmbeddedApiOrigin,
    authImpl = verifyLiveNativeAuthInChild,
  } = {}
) {
  const subprocessOptions = {
    ...options,
    execFileImpl: options.execFileImpl ?? execFileWithChild,
  };
  const initialArtifact = await attestImpl(
    appPath,
    subprocessOptions
  );
  if (
    options.expectedDistribution !== undefined &&
    initialArtifact.distribution !== options.expectedDistribution
  ) {
    throw releaseError(
      'IOS_RELEASE_DISTRIBUTION',
      `Signed artifact distribution is ${String(initialArtifact.distribution)}; expected ${options.expectedDistribution}.`
    );
  }
  assertSameArtifactIdentity(
    initialArtifact.artifactIdentity,
    initialArtifact.artifactIdentity,
    'at initial attestation'
  );
  await originImpl(
    appPath,
    subprocessOptions
  );
  const auth = await authImpl(subprocessOptions);
  const beforeFinalOriginArtifact = await attestImpl(
    appPath,
    subprocessOptions
  );
  assertSameArtifactIdentity(
    initialArtifact.artifactIdentity,
    beforeFinalOriginArtifact.artifactIdentity,
    'while live authentication was running'
  );
  const bundle = await originImpl(
    appPath,
    subprocessOptions
  );
  const artifact = await attestImpl(
    appPath,
    subprocessOptions
  );
  assertSameArtifactIdentity(
    beforeFinalOriginArtifact.artifactIdentity,
    artifact.artifactIdentity,
    'during final origin inspection'
  );
  assertSameArtifactIdentity(
    initialArtifact.artifactIdentity,
    artifact.artifactIdentity,
    'during release preflight'
  );
  return { artifact, bundle, auth };
}

async function main() {
  const { appPath, expectedDistribution } = parseReleasePreflightArgs(
    process.argv.slice(2)
  );
  const result = await runReleasePreflight(appPath, {
    expectedDistribution,
  });
  console.log(
    `Verified ${basename(result.bundle.appPath)} uses signed Expo origin ${result.bundle.embeddedOrigin}.`
  );
  console.log(
    `Verified signed ${result.artifact.architectures} iphoneos artifact for ${result.artifact.bundleId}.`
  );
  console.log(
    `Verified native Google auth and Expo proxy redirect at ${new URL(
      result.auth.authorizationUrl
    ).origin}.`
  );
  console.log(
    `Linked the signed artifact to reviewed mobile source ${result.bundle.reviewedSourceSha256}.`
  );
  console.log(
    'Running-device network observation remains required before release promotion.'
  );
}

if (isDirectModule(import.meta.url, process.argv[1])) {
  main().catch((cause) => {
    console.error(`iOS Release preflight failed:\n${formatErrorChain(cause)}`);
    process.exitCode = 1;
  });
}
