import {
  APP_BUNDLE_ID,
  EXPECTED_APPLICATION_IDENTIFIER,
  EXPECTED_TEAM_IDENTIFIER,
} from './verify-ios-signing.mjs';

export function validSignatureDetails(cdHash = 'a'.repeat(40)) {
  return [
    `Identifier=${APP_BUNDLE_ID}`,
    'Format=app bundle with Mach-O thin (arm64)',
    'CodeDirectory v=20400 size=39704 flags=0x0(none) hashes=1230+7 location=embedded',
    'CMSDigest=0123456789abcdef',
    'Signature size=4798',
    `CDHash=${cdHash}`,
    `TeamIdentifier=${EXPECTED_TEAM_IDENTIFIER}`,
  ].join('\n');
}

export function validSignedEntitlements() {
  return {
    'application-identifier': EXPECTED_APPLICATION_IDENTIFIER,
    'aps-environment': 'development',
    'com.apple.developer.team-identifier': EXPECTED_TEAM_IDENTIFIER,
    'get-task-allow': true,
  };
}

export function validProfileEntitlements() {
  return {
    ...validSignedEntitlements(),
    'keychain-access-groups': [`${EXPECTED_TEAM_IDENTIFIER}.*`],
  };
}

export function codesignEntitlements(
  entitlements = validSignedEntitlements()
) {
  const lines = [
    '[Dict]',
    '\t[Key] application-identifier',
    '\t[Value]',
    `\t\t[String] ${entitlements['application-identifier']}`,
    '\t[Key] aps-environment',
    '\t[Value]',
    `\t\t[String] ${entitlements['aps-environment']}`,
    '\t[Key] com.apple.developer.team-identifier',
    '\t[Value]',
    `\t\t[String] ${entitlements['com.apple.developer.team-identifier']}`,
  ];
  if (entitlements['keychain-access-groups'] !== undefined) {
    lines.push(
      '\t[Key] keychain-access-groups',
      '\t[Value]',
      '\t\t[Array]',
      ...entitlements['keychain-access-groups'].map(
        (value) => `\t\t\t[String] ${value}`
      )
    );
  }
  if (entitlements['beta-reports-active'] !== undefined) {
    lines.push(
      '\t[Key] beta-reports-active',
      '\t[Value]',
      `\t\t[Bool] ${entitlements['beta-reports-active']}`
    );
  }
  lines.push(
    '\t[Key] get-task-allow',
    '\t[Value]',
    `\t\t[Bool] ${entitlements['get-task-allow']}`
  );
  return lines.join('\n');
}
