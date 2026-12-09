import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  commandOutput, execFileWithChild, isRecord, parseJson, releaseError,
} from './release-guard-errors.mjs';
import {
  parseCodesignArtifactIdentity,
  validateSigningCertificate,
} from './verify-ios-signing-evidence.mjs';
import {
  EXPECTED_CALLBACK_SCHEME,
  parseCodesignEntitlements,
  validateCallbackSchemes,
  validateDeviceArtifactMetadata,
  validateEntitlementParity,
  validateProvisioningProfile,
  validateReleaseVersionMetadata,
} from './verify-ios-signing-policy.mjs';
import {
  decodeProvisioningProfile,
} from './verify-ios-profile.mjs';

export {
  assertSameArtifactIdentity,
  parseCodesignArtifactIdentity,
  parseDeveloperCertificates,
  validateSigningCertificate,
} from './verify-ios-signing-evidence.mjs';
export * from './verify-ios-signing-policy.mjs';

export async function attestDeviceReleaseApp(
  appPath,
  {
    execFileImpl = execFileWithChild,
    accessImpl = access,
    mkdtempImpl = mkdtemp,
    rmImpl = rm,
  } = {}
) {
  const absoluteAppPath = resolve(appPath);
  const infoPlistPath = join(absoluteAppPath, 'Info.plist');
  const provisioningPath = join(absoluteAppPath, 'embedded.mobileprovision');
  try {
    await accessImpl(provisioningPath);
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      'Device app has no embedded.mobileprovision.',
      cause
    );
  }
  const temporaryDirectory = await mkdtempImpl(
    join(tmpdir(), 'billingclerk-release-attestation-')
  );
  let operationCause;
  try {
    const infoPlist = parseJson(
      await commandOutput(execFileImpl, '/usr/bin/plutil', [
        '-convert',
        'json',
        '-o',
        '-',
        infoPlistPath,
      ]),
      'IOS_RELEASE_INFO_PLIST',
      'Device Info.plist is not valid JSON.'
    );
    if (!isRecord(infoPlist)) {
      throw releaseError(
        'IOS_RELEASE_INFO_PLIST',
        'Device Info.plist is not an object.'
      );
    }
    validateCallbackSchemes(infoPlist.CFBundleURLTypes);
    const version = validateReleaseVersionMetadata({
      marketingVersion: infoPlist.CFBundleShortVersionString,
      buildNumber: infoPlist.CFBundleVersion,
    });
    const [signatureDetails] = await Promise.all([
      commandOutput(execFileImpl, '/usr/bin/codesign', [
        '-dv',
        '--verbose=4',
        absoluteAppPath,
      ]),
      commandOutput(
        execFileImpl,
        '/usr/bin/codesign',
        ['--verify', '--deep', '--strict', absoluteAppPath],
        { timeoutMs: 120_000 }
      ),
    ]);
    const executablePath = join(
      absoluteAppPath,
      String(infoPlist.CFBundleExecutable ?? '')
    );
    const architectures = await commandOutput(
      execFileImpl,
      '/usr/bin/lipo',
      ['-archs', executablePath]
    );
    const signature = validateDeviceArtifactMetadata({
      bundleId: infoPlist.CFBundleIdentifier,
      executableName: infoPlist.CFBundleExecutable,
      platformName: infoPlist.DTPlatformName,
      architectures,
      signatureDetails,
    });
    const artifactIdentity = parseCodesignArtifactIdentity(signatureDetails);
    const profile = await decodeProvisioningProfile(
      provisioningPath,
      join(temporaryDirectory, 'profile.plist'),
      execFileImpl
    );
    const validatedProfile = validateProvisioningProfile(
      profile,
      signature.teamIdentifier
    );
    const entitlementEvidence = validateEntitlementParity(
      parseCodesignEntitlements(
        await commandOutput(
          execFileImpl,
          '/usr/bin/codesign',
          ['-d', '--entitlements', '-', absoluteAppPath],
          { includeStderr: false }
        )
      ),
      profile.entitlements
    );
    if (entitlementEvidence.distribution !== validatedProfile.distribution) {
      throw releaseError(
        'IOS_RELEASE_PROFILE',
        'Signed entitlement distribution does not match the provisioning profile.'
      );
    }
    const certificatePrefix = join(temporaryDirectory, 'codesign-cert-');
    await commandOutput(
      execFileImpl,
      '/usr/bin/codesign',
      [
        '-d',
        `--extract-certificates=${certificatePrefix}`,
        absoluteAppPath,
      ],
      { timeoutMs: 60_000 }
    );
    let signingLeafCertificate;
    try {
      signingLeafCertificate = await readFile(`${certificatePrefix}0`);
    } catch (cause) {
      throw releaseError(
        'IOS_RELEASE_CERTIFICATE',
        'codesign did not extract a signing leaf certificate.',
        cause
      );
    }
    return {
      appPath: absoluteAppPath,
      bundleId: infoPlist.CFBundleIdentifier,
      executablePath,
      platformName: infoPlist.DTPlatformName,
      architectures,
      teamIdentifier: signature.teamIdentifier,
      artifactIdentity,
      profileExpiration: validatedProfile.expiration,
      distribution: validatedProfile.distribution,
      provisionedDevice: validatedProfile.provisionedDevice,
      callbackScheme: EXPECTED_CALLBACK_SCHEME,
      marketingVersion: version.marketingVersion,
      buildNumber: version.buildNumber,
      entitlementEvidence,
      certificateEvidence: validateSigningCertificate(
        signingLeafCertificate,
        profile.developerCertificates
      ),
    };
  } catch (cause) {
    operationCause = cause;
    throw cause;
  } finally {
    try {
      await rmImpl(temporaryDirectory, { recursive: true, force: true });
    } catch (cleanupCause) {
      if (operationCause instanceof Error) {
        Object.defineProperty(operationCause, 'cleanupCause', {
          configurable: true,
          value: cleanupCause,
        });
      } else {
        throw cleanupCause;
      }
    }
  }
}
