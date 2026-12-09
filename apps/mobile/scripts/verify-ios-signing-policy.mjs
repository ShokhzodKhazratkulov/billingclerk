import { isRecord, releaseError } from './release-guard-errors.mjs';

export const APP_BUNDLE_ID = 'com.billingclerk.ios';
export const EXPECTED_TEAM_IDENTIFIER = 'N96KGK7V29';
export const EXPECTED_DEVICE_UDID = '00008120-000E70C82240C01E';
export const EXPECTED_APPLICATION_IDENTIFIER =
  `${EXPECTED_TEAM_IDENTIFIER}.${APP_BUNDLE_ID}`;
export const EXPECTED_CALLBACK_SCHEME = 'billingclerk';
export const EXPECTED_MARKETING_VERSION = '1.0.0';
// Tracks `app.json`'s ios.buildNumber, which is bumped by hand because
// `eas.json` sets `autoIncrement: false`. Moved to 2608.17.1: the first build
// carrying the Electric Blue redesign (owner-locked 2026-08-16) on top of the
// §18 close-all program. 2608.14.1 and 2608.16.1 were built but never
// submitted; Apple rejects a reused build number, so a bump is mandatory per
// build, not optional. This pin drifted silently once — app.json advanced and
// nothing here followed, so the signing guard failed against a build number
// that no longer existed. Bump both together or this guard describes a past
// artifact.
export const EXPECTED_BUILD_NUMBER = '2609.09.10';

const REQUIRED_ENTITLEMENT_KEYS = [
  'application-identifier',
  'aps-environment',
  'com.apple.developer.team-identifier',
  'get-task-allow',
];

export function validateCallbackSchemes(urlTypes) {
  if (!Array.isArray(urlTypes) || urlTypes.length === 0) {
    throw releaseError(
      'IOS_RELEASE_CALLBACK_SCHEME',
      'Info.plist has no CFBundleURLTypes.'
    );
  }
  const schemes = [];
  for (const urlType of urlTypes) {
    if (
      !isRecord(urlType) ||
      !Array.isArray(urlType.CFBundleURLSchemes) ||
      urlType.CFBundleURLSchemes.some(
        (scheme) => typeof scheme !== 'string' || scheme.length === 0
      )
    ) {
      throw releaseError(
        'IOS_RELEASE_CALLBACK_SCHEME',
        'Info.plist contains malformed CFBundleURLSchemes.'
      );
    }
    schemes.push(...urlType.CFBundleURLSchemes);
  }
  const callbackSchemeCount = schemes.filter(
    (scheme) => scheme === EXPECTED_CALLBACK_SCHEME
  ).length;
  if (callbackSchemeCount !== 1) {
    throw releaseError(
      'IOS_RELEASE_CALLBACK_SCHEME',
      `Info.plist must contain exactly one ${EXPECTED_CALLBACK_SCHEME} callback scheme; found ${callbackSchemeCount}.`
    );
  }
  return schemes;
}

export function validateReleaseVersionMetadata({
  marketingVersion,
  buildNumber,
}) {
  if (marketingVersion !== EXPECTED_MARKETING_VERSION) {
    throw releaseError(
      'IOS_RELEASE_VERSION',
      `Signed marketing version is ${String(marketingVersion)}; expected ${EXPECTED_MARKETING_VERSION}.`
    );
  }
  if (buildNumber !== EXPECTED_BUILD_NUMBER) {
    throw releaseError(
      'IOS_RELEASE_VERSION',
      `Signed build number is ${String(buildNumber)}; expected ${EXPECTED_BUILD_NUMBER}.`
    );
  }
  return {
    marketingVersion: EXPECTED_MARKETING_VERSION,
    buildNumber: EXPECTED_BUILD_NUMBER,
  };
}

export function validateDeviceArtifactMetadata({
  bundleId,
  executableName,
  platformName,
  architectures,
  signatureDetails,
}) {
  if (bundleId !== APP_BUNDLE_ID) {
    throw releaseError(
      'IOS_RELEASE_BUNDLE_ID',
      `Device app bundle identifier is ${bundleId}; expected ${APP_BUNDLE_ID}.`
    );
  }
  if (!executableName || executableName.includes('/')) {
    throw releaseError(
      'IOS_RELEASE_EXECUTABLE',
      'Device app has an invalid CFBundleExecutable.'
    );
  }
  if (platformName !== 'iphoneos') {
    throw releaseError(
      'IOS_RELEASE_PLATFORM',
      `Device app platform is ${platformName}; expected iphoneos.`
    );
  }
  const architectureList = architectures.trim().split(/\s+/).filter(Boolean);
  if (
    architectureList.length !== 1 ||
    architectureList[0].toLowerCase() !== 'arm64'
  ) {
    throw releaseError(
      'IOS_RELEASE_ARCHITECTURE',
      `Device app architectures are ${architectures.trim() || 'missing'}; expected arm64 only.`
    );
  }
  if (
    /Signature=adhoc/i.test(signatureDetails) ||
    Number(signatureDetails.match(/Signature size=(\d+)/i)?.[1] ?? 0) <= 0 ||
    !/CMSDigest=\S+/i.test(signatureDetails)
  ) {
    throw releaseError(
      'IOS_RELEASE_SIGNATURE',
      'Device app does not have a non-ad-hoc CMS signature.'
    );
  }
  const teamIdentifier =
    signatureDetails.match(/TeamIdentifier=([A-Z0-9]+)/i)?.[1];
  if (teamIdentifier !== EXPECTED_TEAM_IDENTIFIER) {
    throw releaseError(
      'IOS_RELEASE_SIGNATURE',
      `Device app signature team is ${teamIdentifier ?? 'missing'}; expected ${EXPECTED_TEAM_IDENTIFIER}.`
    );
  }
  if (
    !new RegExp(
      `^Identifier=${APP_BUNDLE_ID.replaceAll('.', '\\.')}$`,
      'm'
    ).test(signatureDetails)
  ) {
    throw releaseError(
      'IOS_RELEASE_SIGNATURE',
      'Device app signature identifier does not match the app.'
    );
  }
  return { teamIdentifier };
}

function parseCodesignEntitlementValue(lines, key) {
  const stringValues = lines
    .map((line) => line.match(/^\s*\[String\]\s(.*)$/)?.[1])
    .filter((value) => value !== undefined);
  const boolValue = lines
    .map((line) => line.match(/^\s*\[Bool\]\s(true|false)$/)?.[1])
    .find((value) => value !== undefined);
  if (lines.some((line) => /^\s*\[Array\]\s*$/.test(line))) {
    return stringValues;
  }
  if (stringValues.length === 1) return stringValues[0];
  if (boolValue !== undefined) return boolValue === 'true';
  throw releaseError(
    'IOS_RELEASE_ENTITLEMENTS',
    `Signed entitlement ${key} has an unsupported or malformed value.`
  );
}

export function parseCodesignEntitlements(output) {
  const lines = output.split('\n');
  if (lines[0]?.trim() !== '[Dict]') {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      'codesign returned malformed entitlement data.'
    );
  }
  const keyIndexes = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^\s*\[Key\]\s(.+)$/);
    if (match) keyIndexes.push({ index, key: match[1] });
  }
  const entitlements = Object.create(null);
  for (let position = 0; position < keyIndexes.length; position += 1) {
    const { index, key } = keyIndexes[position];
    if (Object.hasOwn(entitlements, key)) {
      throw releaseError(
        'IOS_RELEASE_ENTITLEMENTS',
        `Signed entitlements contain duplicate key ${key}.`
      );
    }
    const end = keyIndexes[position + 1]?.index ?? lines.length;
    entitlements[key] = parseCodesignEntitlementValue(
      lines.slice(index + 1, end),
      key
    );
  }
  return Object.fromEntries(Object.entries(entitlements));
}

function stableValue(value) {
  if (Array.isArray(value)) return [...value].sort().map(stableValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stableValue(value[key])])
    );
  }
  return value;
}

function valuesMatch(left, right) {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

function profilePatternAllows(value, pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) return false;
  if (!pattern.includes('*')) return value === pattern;
  if (
    !pattern.startsWith(`${EXPECTED_TEAM_IDENTIFIER}.`) ||
    pattern.indexOf('*') !== pattern.length - 1
  ) {
    return false;
  }
  return value.startsWith(pattern.slice(0, -1));
}

function validateKeychainAccessGroups(
  signedEntitlements,
  profileEntitlements
) {
  const profileGroups = profileEntitlements['keychain-access-groups'];
  if (
    !Array.isArray(profileGroups) ||
    profileGroups.length === 0 ||
    profileGroups.some(
      (group) => typeof group !== 'string' || group.length === 0
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      'Provisioning profile has no valid keychain access-group authorization.'
    );
  }
  const signedGroups = signedEntitlements['keychain-access-groups'];
  let effectiveGroups;
  let source;
  if (signedGroups === undefined) {
    effectiveGroups = [EXPECTED_APPLICATION_IDENTIFIER];
    source = 'implicit-application-identifier';
  } else {
    if (
      !Array.isArray(signedGroups) ||
      signedGroups.length !== 1 ||
      signedGroups[0] !== EXPECTED_APPLICATION_IDENTIFIER
    ) {
      throw releaseError(
        'IOS_RELEASE_ENTITLEMENTS',
        'Signed keychain access groups must be absent or limited to the app identifier.'
      );
    }
    effectiveGroups = signedGroups;
    source = 'explicit-app-identifier';
  }
  if (
    effectiveGroups.some(
      (group) =>
        !profileGroups.some((pattern) =>
          profilePatternAllows(group, pattern)
        )
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      'The provisioning profile does not authorize the app keychain access group.'
    );
  }
  return { effectiveGroups, source };
}

export function validateEntitlementParity(
  signedEntitlements,
  profileEntitlements
) {
  if (!isRecord(signedEntitlements) || !isRecord(profileEntitlements)) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      'Signed or profile entitlements are malformed.'
    );
  }
  for (const key of REQUIRED_ENTITLEMENT_KEYS) {
    if (
      !Object.hasOwn(signedEntitlements, key) ||
      !Object.hasOwn(profileEntitlements, key) ||
      !valuesMatch(signedEntitlements[key], profileEntitlements[key])
    ) {
      throw releaseError(
        'IOS_RELEASE_ENTITLEMENTS',
        `Signed entitlement ${key} does not match the provisioning profile.`
      );
    }
  }
  if (
    signedEntitlements['application-identifier'] !==
      EXPECTED_APPLICATION_IDENTIFIER ||
    signedEntitlements['com.apple.developer.team-identifier'] !==
      EXPECTED_TEAM_IDENTIFIER ||
    typeof signedEntitlements['get-task-allow'] !== 'boolean'
  ) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      'Signed app identifier, team, or get-task-allow is invalid.'
    );
  }
  const getTaskAllow = signedEntitlements['get-task-allow'];
  const pushEnvironment = signedEntitlements['aps-environment'];
  const signedBetaReportsActive =
    signedEntitlements['beta-reports-active'];
  const profileBetaReportsActive =
    profileEntitlements['beta-reports-active'];
  let distribution;
  if (getTaskAllow) {
    distribution = 'development';
  } else if (profileBetaReportsActive === true) {
    distribution = 'app-store';
  } else {
    distribution = 'release-testing';
  }
  const expectedPushEnvironment = getTaskAllow
    ? 'development'
    : 'production';
  if (pushEnvironment !== expectedPushEnvironment) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      `Signed ${distribution} app has invalid APNs environment ${String(pushEnvironment)}.`
    );
  }
  if (distribution === 'app-store') {
    if (signedBetaReportsActive !== true) {
      throw releaseError(
        'IOS_RELEASE_ENTITLEMENTS',
        'Signed app-store app must carry the TestFlight beta entitlement granted by its profile.'
      );
    }
  } else if (
    signedBetaReportsActive !== undefined ||
    profileBetaReportsActive !== undefined
  ) {
    throw releaseError(
      'IOS_RELEASE_ENTITLEMENTS',
      `Signed ${distribution} app must not carry a TestFlight beta entitlement.`
    );
  }
  const keychainGroups = validateKeychainAccessGroups(
    signedEntitlements,
    profileEntitlements
  );
  for (const [key, value] of Object.entries(signedEntitlements)) {
    if (key === 'keychain-access-groups') continue;
    if (
      !Object.hasOwn(profileEntitlements, key) ||
      !valuesMatch(value, profileEntitlements[key])
    ) {
      throw releaseError(
        'IOS_RELEASE_ENTITLEMENTS',
        `Signed entitlement ${key} is not granted identically by the provisioning profile.`
      );
    }
  }
  return {
    applicationIdentifier: EXPECTED_APPLICATION_IDENTIFIER,
    teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
    getTaskAllow,
    distribution,
    pushEnvironment,
    keychainAccessGroups: keychainGroups.effectiveGroups,
    keychainAccessGroupSource: keychainGroups.source,
  };
}

export function validateProvisioningProfile(
  {
    teamIdentifier,
    applicationIdentifier,
    expirationDate,
    provisionedDevices,
    entitlements,
  },
  signatureTeamIdentifier,
  now = new Date()
) {
  if (
    teamIdentifier !== EXPECTED_TEAM_IDENTIFIER ||
    teamIdentifier !== signatureTeamIdentifier
  ) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      'Provisioning profile team does not match the signature.'
    );
  }
  if (applicationIdentifier !== EXPECTED_APPLICATION_IDENTIFIER) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      `Provisioning application identifier is ${applicationIdentifier}; expected ${EXPECTED_APPLICATION_IDENTIFIER}.`
    );
  }
  const expiration = new Date(expirationDate);
  if (
    Number.isNaN(expiration.getTime()) ||
    expiration.getTime() <= now.getTime()
  ) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      'Provisioning profile is expired or has no valid expiration.'
    );
  }
  if (!isRecord(entitlements)) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      'Provisioning profile entitlements are malformed.'
    );
  }
  const getTaskAllow = entitlements['get-task-allow'];
  if (getTaskAllow === true) {
    if (
      entitlements['aps-environment'] !== 'development' ||
      entitlements['beta-reports-active'] !== undefined ||
      !Array.isArray(provisionedDevices) ||
      !provisionedDevices.includes(EXPECTED_DEVICE_UDID)
    ) {
      throw releaseError(
        'IOS_RELEASE_PROFILE',
        `Development profile must authorize development APNs and device ${EXPECTED_DEVICE_UDID}.`
      );
    }
    return {
      distribution: 'development',
      expiration,
      provisionedDevice: EXPECTED_DEVICE_UDID,
      teamIdentifier,
    };
  }
  if (getTaskAllow !== false || entitlements['aps-environment'] !== 'production') {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      'Distribution profile must disable debugging and authorize production APNs.'
    );
  }
  if (entitlements['beta-reports-active'] === true) {
    if (provisionedDevices !== undefined) {
      throw releaseError(
        'IOS_RELEASE_PROFILE',
        'App Store profile must authorize TestFlight without development devices.'
      );
    }
    return {
      distribution: 'app-store',
      expiration,
      provisionedDevice: null,
      teamIdentifier,
    };
  }
  if (
    entitlements['beta-reports-active'] !== undefined ||
    !Array.isArray(provisionedDevices) ||
    !provisionedDevices.includes(EXPECTED_DEVICE_UDID)
  ) {
    throw releaseError(
      'IOS_RELEASE_PROFILE',
      `Release-testing profile must authorize production APNs and device ${EXPECTED_DEVICE_UDID} without TestFlight.`
    );
  }
  return {
    distribution: 'release-testing',
    expiration,
    provisionedDevice: EXPECTED_DEVICE_UDID,
    teamIdentifier,
  };
}
