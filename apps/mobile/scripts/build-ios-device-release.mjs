#!/usr/bin/env node

import {
  access,
  mkdir,
  mkdtemp,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ReleaseGuardError,
  execFileWithChild,
  formatErrorChain,
  runExecFileWithHardTimeout,
} from './release-guard-errors.mjs';
import {
  RELEASE_SOURCE_HASH_KEY,
  assertReleaseSourceUnchanged,
  reviewReleaseOriginSources,
} from './verify-ios-source-provenance.mjs';
import { isDirectModule } from './cli-entrypoint.mjs';
import {
  RELEASE_RUNTIME_CONTRACT,
  RELEASE_RUNTIME_CONTRACT_KEY,
  RELEASE_UNSAFE_PUBLIC_ENV,
} from './release-runtime-contract.mjs';

export const PREBUILD_TIMEOUT_MS = 10 * 60_000;
export const XCODEBUILD_TIMEOUT_MS = 45 * 60_000;
// Three full signing passes, two Hermes inspections, and the isolated auth
// probe must all fit inside this outer coordinator deadline.
export const VERIFY_TIMEOUT_MS = 25 * 60_000;
export const DEVICE_RELEASE_BUILD_USAGE =
  'Usage: npm run build:ios:device-release [-- --help]';
export const RELEASE_SOURCE_HASH_ENV =
  'BILLINGCLERK_RELEASE_ORIGIN_SOURCE_SHA256';
export const RELEASE_TESTING_DISTRIBUTION = 'release-testing';

const EXPECTED_TEAM_IDENTIFIER = 'N96KGK7V29';
// `expo prebuild` derives the Xcode workspace, scheme, and product name from a
// sanitised `expo.name`. The public display name is now Haulspan, so these
// artefacts are named Haulspan. The BILLINGCLERK_* environment variable and
// every other technical identifier are deliberately unchanged.
export const XCODE_PRODUCT_NAME = 'Haulspan';
const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const defaultMobileDirectory = resolve(scriptDirectory, '..');
const dynamicConfigNames = [
  'app.config.ts',
  'app.config.mts',
  'app.config.cts',
  'app.config.mjs',
  'app.config.cjs',
  'app.config.js',
];

function buildError(code, message, cause) {
  return new ReleaseGuardError(
    code,
    message,
    cause === undefined ? undefined : { cause }
  );
}

export function releaseTestingExportOptionsSource() {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>destination</key>',
    '  <string>export</string>',
    '  <key>manageAppVersionAndBuildNumber</key>',
    '  <false/>',
    '  <key>method</key>',
    `  <string>${RELEASE_TESTING_DISTRIBUTION}</string>`,
    '  <key>signingStyle</key>',
    '  <string>automatic</string>',
    '  <key>stripSwiftSymbols</key>',
    '  <true/>',
    '  <key>teamID</key>',
    `  <string>${EXPECTED_TEAM_IDENTIFIER}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function parseDeviceReleaseBuildArgs(args) {
  if (args.length === 0) return { help: false };
  if (args.length === 1 && args[0] === '--help') {
    return { help: true };
  }
  throw buildError(
    'IOS_RELEASE_USAGE',
    DEVICE_RELEASE_BUILD_USAGE
  );
}

export async function runTimedBuildCommand(
  execFileImpl,
  command,
  args,
  { cwd, env, timeoutMs, maxBuffer = 128 * 1024 * 1024 }
) {
  try {
    return await runExecFileWithHardTimeout(
      execFileImpl,
      command,
      args,
      {
        cwd,
        env,
        maxBuffer,
        timeoutMs,
        timeoutCode: 'IOS_RELEASE_BUILD_TIMEOUT',
        timeoutMessage: `${command} exceeded its ${timeoutMs}ms timeout.`,
      }
    );
  } catch (cause) {
    if (cause instanceof ReleaseGuardError) throw cause;
    throw buildError(
      'IOS_RELEASE_BUILD_COMMAND',
      `${command} failed during the device Release gate.`,
      cause
    );
  }
}

function dynamicConfigSource() {
  return [
    "'use strict';",
    "const appJson = require('./app.json');",
    `const sourceSha256 = process.env.${RELEASE_SOURCE_HASH_ENV};`,
    "if (!/^[a-f0-9]{64}$/.test(sourceSha256 ?? '')) {",
    "  throw new Error('Canonical iOS Release source provenance is missing.');",
    '}',
    'module.exports = {',
    '  ...appJson.expo,',
    '  extra: {',
    '    ...appJson.expo.extra,',
    `    ${RELEASE_SOURCE_HASH_KEY}: sourceSha256,`,
    `    ${RELEASE_RUNTIME_CONTRACT_KEY}: ${JSON.stringify(
      RELEASE_RUNTIME_CONTRACT
    )},`,
    '  },',
    '};',
    '',
  ].join('\n');
}

export async function installReleaseProvenanceConfig(
  mobileDirectory,
  {
    accessImpl = access,
    writeFileImpl = writeFile,
    unlinkImpl = unlink,
  } = {}
) {
  for (const name of dynamicConfigNames) {
    try {
      await accessImpl(join(mobileDirectory, name));
    } catch (cause) {
      if (cause?.code === 'ENOENT') continue;
      throw buildError(
        'IOS_RELEASE_BUILD_CONFIG',
        `Could not inspect ${name} before the canonical Release build.`,
        cause
      );
    }
    throw buildError(
      'IOS_RELEASE_BUILD_CONFIG',
      `${name} would override the canonical Release provenance config.`
    );
  }

  const configPath = join(mobileDirectory, 'app.config.cjs');
  try {
    await writeFileImpl(configPath, dynamicConfigSource(), {
      encoding: 'utf8',
      flag: 'wx',
    });
  } catch (cause) {
    throw buildError(
      'IOS_RELEASE_BUILD_CONFIG',
      'Could not install the canonical Release provenance config.',
      cause
    );
  }
  let removed = false;
  return async () => {
    if (removed) return;
    try {
      await unlinkImpl(configPath);
      removed = true;
    } catch (cause) {
      throw buildError(
        'IOS_RELEASE_BUILD_CONFIG',
        'Could not remove the temporary Release provenance config.',
        cause
      );
    }
  };
}

export async function runDeviceReleaseBuild({
  execFileImpl = execFileWithChild,
  mobileDirectory = defaultMobileDirectory,
  environment = process.env,
  derivedDataPath,
  mkdtempImpl = mkdtemp,
  rmImpl = rm,
  prebuildTimeoutMs = PREBUILD_TIMEOUT_MS,
  xcodebuildTimeoutMs = XCODEBUILD_TIMEOUT_MS,
  verifyTimeoutMs = VERIFY_TIMEOUT_MS,
  reviewSourcesImpl = reviewReleaseOriginSources,
  installProvenanceConfigImpl = installReleaseProvenanceConfig,
  mkdirImpl = mkdir,
  writeFileImpl = writeFile,
} = {}) {
  const configuredDerivedDataPath =
    derivedDataPath ??
    environment.BILLINGCLERK_DERIVED_DATA_PATH;
  const ownsDerivedDataPath = configuredDerivedDataPath === undefined;
  const resolvedDerivedDataPath =
    configuredDerivedDataPath ??
    await mkdtempImpl(
      join(tmpdir(), 'BillingClerkDeviceReleaseDerivedData-')
    );
  const expoCli = join(mobileDirectory, 'node_modules', 'expo', 'bin', 'cli');
  const workspace = join(
    mobileDirectory,
    'ios',
    `${XCODE_PRODUCT_NAME}.xcworkspace`
  );
  const verifier = join(
    mobileDirectory,
    'scripts',
    'verify-ios-release.mjs'
  );
  const archivePath = join(
    resolvedDerivedDataPath,
    `${XCODE_PRODUCT_NAME}.xcarchive`
  );
  const exportPath = join(
    resolvedDerivedDataPath,
    'ReleaseTestingExport'
  );
  const exportOptionsPath = join(
    resolvedDerivedDataPath,
    'ReleaseTestingExportOptions.plist'
  );
  const extractedPayloadPath = join(
    resolvedDerivedDataPath,
    'ReleaseTestingPayload'
  );
  const ipaPath = join(exportPath, `${XCODE_PRODUCT_NAME}.ipa`);
  const appPath = join(
    extractedPayloadPath,
    'Payload',
    `${XCODE_PRODUCT_NAME}.app`
  );
  const releaseEnvironment = { ...environment };
  delete releaseEnvironment.EXPO_PUBLIC_API_ORIGIN;
  for (const name of RELEASE_UNSAFE_PUBLIC_ENV) {
    releaseEnvironment[name] = 'false';
  }
  const sourceBeforeBuild = await reviewSourcesImpl({
    mobileDirectory,
  });
  releaseEnvironment[RELEASE_SOURCE_HASH_ENV] =
    sourceBeforeBuild.sourceSha256;
  const removeProvenanceConfig =
    await installProvenanceConfigImpl(mobileDirectory);

  try {
    await runTimedBuildCommand(
      execFileImpl,
      process.execPath,
      [expoCli, 'prebuild', '--platform', 'ios', '--clean'],
      {
        cwd: mobileDirectory,
        env: releaseEnvironment,
        timeoutMs: prebuildTimeoutMs,
      }
    );
    assertReleaseSourceUnchanged(
      sourceBeforeBuild,
      await reviewSourcesImpl({ mobileDirectory }),
      'during clean Expo prebuild'
    );
    await runTimedBuildCommand(
      execFileImpl,
      '/usr/bin/xcodebuild',
      [
        'clean',
        'archive',
        '-workspace',
        workspace,
        '-scheme',
        XCODE_PRODUCT_NAME,
        '-configuration',
        'Release',
        '-destination',
        'generic/platform=iOS',
        '-archivePath',
        archivePath,
        '-derivedDataPath',
        resolvedDerivedDataPath,
        '-allowProvisioningUpdates',
        '-allowProvisioningDeviceRegistration',
        'ARCHS=arm64',
        `DEVELOPMENT_TEAM=${EXPECTED_TEAM_IDENTIFIER}`,
        'ONLY_ACTIVE_ARCH=NO',
      ],
      {
        cwd: mobileDirectory,
        env: releaseEnvironment,
        timeoutMs: xcodebuildTimeoutMs,
      }
    );
    assertReleaseSourceUnchanged(
      sourceBeforeBuild,
      await reviewSourcesImpl({ mobileDirectory }),
      'during Xcode archive'
    );
    try {
      await writeFileImpl(
        exportOptionsPath,
        releaseTestingExportOptionsSource(),
        'utf8'
      );
    } catch (cause) {
      throw buildError(
        'IOS_RELEASE_EXPORT_CONFIG',
        'Could not write the release-testing export options.',
        cause
      );
    }
    await runTimedBuildCommand(
      execFileImpl,
      '/usr/bin/xcodebuild',
      [
        '-exportArchive',
        '-archivePath',
        archivePath,
        '-exportPath',
        exportPath,
        '-exportOptionsPlist',
        exportOptionsPath,
        '-allowProvisioningUpdates',
      ],
      {
        cwd: mobileDirectory,
        env: releaseEnvironment,
        timeoutMs: xcodebuildTimeoutMs,
      }
    );
    assertReleaseSourceUnchanged(
      sourceBeforeBuild,
      await reviewSourcesImpl({ mobileDirectory }),
      'during Xcode release-testing export'
    );
    try {
      await mkdirImpl(extractedPayloadPath, { recursive: true });
    } catch (cause) {
      throw buildError(
        'IOS_RELEASE_EXPORT_EXTRACT',
        'Could not prepare the release-testing extraction directory.',
        cause
      );
    }
    await runTimedBuildCommand(
      execFileImpl,
      '/usr/bin/ditto',
      ['-x', '-k', ipaPath, extractedPayloadPath],
      {
        cwd: mobileDirectory,
        env: releaseEnvironment,
        timeoutMs: prebuildTimeoutMs,
      }
    );
    assertReleaseSourceUnchanged(
      sourceBeforeBuild,
      await reviewSourcesImpl({ mobileDirectory }),
      'during release-testing extraction'
    );
    await runTimedBuildCommand(
      execFileImpl,
      process.execPath,
      [
        verifier,
        '--distribution',
        RELEASE_TESTING_DISTRIBUTION,
        appPath,
      ],
      {
        cwd: mobileDirectory,
        env: releaseEnvironment,
        timeoutMs: verifyTimeoutMs,
      }
    );
    assertReleaseSourceUnchanged(
      sourceBeforeBuild,
      await reviewSourcesImpl({ mobileDirectory }),
      'during final Release verification'
    );
  } catch (operationCause) {
    const cleanupCauses = [];
    try {
      await removeProvenanceConfig();
    } catch (cleanupCause) {
      cleanupCauses.push(cleanupCause);
    }
    if (ownsDerivedDataPath) {
      try {
        await rmImpl(resolvedDerivedDataPath, {
          force: true,
          recursive: true,
        });
      } catch (cleanupCause) {
        cleanupCauses.push(cleanupCause);
      }
    }
    if (operationCause instanceof Error && cleanupCauses.length > 0) {
      Object.defineProperty(operationCause, 'cleanupCause', {
        configurable: true,
        value:
          cleanupCauses.length === 1
            ? cleanupCauses[0]
            : new AggregateError(
                cleanupCauses,
                'Multiple Release-build cleanup operations failed.'
              ),
      });
    }
    throw operationCause;
  }
  await removeProvenanceConfig();
  return { appPath, derivedDataPath: resolvedDerivedDataPath };
}

const isDirectRun = isDirectModule(import.meta.url, process.argv[1]);

if (isDirectRun) {
  Promise.resolve()
    .then(() => parseDeviceReleaseBuildArgs(process.argv.slice(2)))
    .then((parsed) => {
      if (parsed.help) {
        console.log(DEVICE_RELEASE_BUILD_USAGE);
        return null;
      }
      return runDeviceReleaseBuild();
    })
    .then((result) => {
      if (!result) return;
      const { appPath } = result;
      console.log(`Device Release gate passed: ${appPath}`);
    })
    .catch((cause) => {
      console.error(`Device Release build failed:\n${formatErrorChain(cause)}`);
      process.exitCode = 1;
    });
}
