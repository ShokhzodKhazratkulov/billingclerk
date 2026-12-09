import {
  commandOutput,
  parseJson,
  releaseError,
} from './release-guard-errors.mjs';
import {
  parseDeveloperCertificates,
} from './verify-ios-signing-evidence.mjs';

export async function decodeProvisioningProfile(
  provisioningPath,
  decodedProfilePath,
  execFileImpl
) {
  try {
    await commandOutput(
      execFileImpl,
      '/usr/bin/security',
      ['cms', '-D', '-i', provisioningPath, '-o', decodedProfilePath],
      { includeStderr: false }
    );
  } catch (cause) {
    throw releaseError(
      'IOS_RELEASE_PROFILE_DECODE',
      'macOS security could not decode the provisioning profile. Run the gate from a normal Terminal session with keychain access; sandboxed processes can fail certificate import.',
      cause
    );
  }
  const profileValue = (key, format = 'raw') =>
    commandOutput(execFileImpl, '/usr/bin/plutil', [
      '-extract',
      key,
      format,
      '-o',
      '-',
      decodedProfilePath,
    ]);
  const values = await Promise.all([
    profileValue('TeamIdentifier.0'),
    profileValue('Entitlements.application-identifier'),
    profileValue('ExpirationDate'),
    profileValue('Entitlements', 'json'),
    profileValue('DeveloperCertificates', 'xml1'),
  ]);
  const entitlements = parseJson(
    values[3],
    'IOS_RELEASE_ENTITLEMENTS',
    'Provisioning profile entitlements are not valid JSON.'
  );
  const provisionedDevices =
    entitlements['get-task-allow'] === true ||
    entitlements['beta-reports-active'] !== true
    ? parseJson(
        await profileValue('ProvisionedDevices', 'json'),
        'IOS_RELEASE_PROFILE',
        'ProvisionedDevices is not valid JSON.'
      )
    : undefined;
  return {
    teamIdentifier: values[0],
    applicationIdentifier: values[1],
    expirationDate: values[2],
    provisionedDevices,
    entitlements,
    developerCertificates: parseDeveloperCertificates(values[4]),
  };
}
