import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import {
  APP_BUNDLE_ID,
  EXPECTED_APPLICATION_IDENTIFIER,
  EXPECTED_MARKETING_VERSION,
  EXPECTED_BUILD_NUMBER,
  EXPECTED_DEVICE_UDID,
  EXPECTED_TEAM_IDENTIFIER,
  assertSameArtifactIdentity,
  parseCodesignArtifactIdentity,
  parseCodesignEntitlements,
  parseDeveloperCertificates,
  validateCallbackSchemes,
  validateDeviceArtifactMetadata,
  validateEntitlementParity,
  validateProvisioningProfile,
  validateReleaseVersionMetadata,
  validateSigningCertificate,
} from './verify-ios-signing.mjs';
import {
  codesignEntitlements,
  validProfileEntitlements,
  validSignatureDetails,
  validSignedEntitlements,
} from './verify-ios-signing-test-fixtures.mjs';

describe('callback scheme and device artifact identity', () => {
  it('does not request team-wide keychain sharing in Expo config', async () => {
    const appJson = JSON.parse(
      await readFile(new URL('../app.json', import.meta.url), 'utf8')
    );
    assert.equal(appJson.expo.ios.entitlements, undefined);
    assert.equal(appJson.expo.version, EXPECTED_MARKETING_VERSION);
    assert.equal(appJson.expo.ios.buildNumber, EXPECTED_BUILD_NUMBER);
    assert.equal(appJson.expo.ios.config.usesNonExemptEncryption, false);
  });

  it('requires the signed marketing and build versions declared for release', () => {
    assert.deepEqual(
      validateReleaseVersionMetadata({
        marketingVersion: EXPECTED_MARKETING_VERSION,
        buildNumber: EXPECTED_BUILD_NUMBER,
      }),
      {
        marketingVersion: EXPECTED_MARKETING_VERSION,
        buildNumber: EXPECTED_BUILD_NUMBER,
      }
    );
    assert.throws(
      () =>
        validateReleaseVersionMetadata({
          marketingVersion: '9.9.9',
          buildNumber: EXPECTED_BUILD_NUMBER,
        }),
      /marketing version/
    );
    assert.throws(
      () =>
        validateReleaseVersionMetadata({
          marketingVersion: EXPECTED_MARKETING_VERSION,
          buildNumber: '1',
        }),
      /build number/
    );
  });

  it('requires exactly one billingclerk callback scheme', () => {
    assert.deepEqual(
      validateCallbackSchemes([
        { CFBundleURLSchemes: ['billingclerk', APP_BUNDLE_ID] },
      ]),
      ['billingclerk', APP_BUNDLE_ID]
    );
    assert.throws(() => validateCallbackSchemes(undefined), /no CFBundleURLTypes/);
    assert.throws(
      () => validateCallbackSchemes([{ CFBundleURLSchemes: ['wrong'] }]),
      /found 0/
    );
    assert.throws(
      () =>
        validateCallbackSchemes([
          { CFBundleURLSchemes: ['billingclerk'] },
          { CFBundleURLSchemes: ['billingclerk'] },
        ]),
      /found 2/
    );
    assert.throws(
      () => validateCallbackSchemes([{ CFBundleURLSchemes: 'billingclerk' }]),
      /malformed/
    );
  });

  it('accepts only the expected signed arm64 iphoneos identity', () => {
    const valid = {
      bundleId: APP_BUNDLE_ID,
      executableName: 'BillingClerk',
      platformName: 'iphoneos',
      architectures: 'arm64',
      signatureDetails: validSignatureDetails(),
    };
    assert.deepEqual(validateDeviceArtifactMetadata(valid), {
      teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
    });
    assert.throws(
      () => validateDeviceArtifactMetadata({ ...valid, bundleId: 'evil.app' }),
      /bundle identifier/
    );
    assert.throws(
      () =>
        validateDeviceArtifactMetadata({
          ...valid,
          architectures: 'arm64 x86_64',
        }),
      /arm64 only/
    );
    assert.throws(
      () =>
        validateDeviceArtifactMetadata({
          ...valid,
          platformName: 'iphonesimulator',
        }),
      /iphoneos/
    );
    assert.throws(
      () =>
        validateDeviceArtifactMetadata({
          ...valid,
          signatureDetails: 'Signature=adhoc',
        }),
      /non-ad-hoc/
    );
  });

  it('requires one valid embedded CodeDirectory and cryptographic CDHash', () => {
    const artifactIdentity = parseCodesignArtifactIdentity(
      validSignatureDetails('A'.repeat(40))
    );
    assert.deepEqual(artifactIdentity, {
      cdHash: 'a'.repeat(40),
      codeDirectory: {
        version: 20400,
        size: 39704,
        flags: '0x0',
        codeSlots: 1230,
        specialSlots: 7,
        location: 'embedded',
      },
    });
    assert.equal(
      assertSameArtifactIdentity(
        artifactIdentity,
        structuredClone(artifactIdentity),
        'during a test'
      ).cdHash,
      artifactIdentity.cdHash
    );
    assert.throws(
      () =>
        parseCodesignArtifactIdentity(
          validSignatureDetails().replace(/^CodeDirectory.*\n/m, '')
        ),
      (error) => error.code === 'IOS_RELEASE_ARTIFACT_IDENTITY'
    );
    assert.throws(
      () =>
        parseCodesignArtifactIdentity(
          validSignatureDetails().replace(/CDHash=[a-f0-9]+/, 'CDHash=1234')
        ),
      /invalid CodeDirectory CDHash/
    );
    assert.throws(
      () =>
        assertSameArtifactIdentity(
          artifactIdentity,
          parseCodesignArtifactIdentity(
            validSignatureDetails('b'.repeat(40))
          ),
          'during a test'
        ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_ARTIFACT_IDENTITY');
        assert.match(error.message, /CDHash does not match/);
        return true;
      }
    );
  });
});

describe('signing entitlement and provisioning profile evidence', () => {
  it('parses signed entitlements and applies profile allowlist semantics', () => {
    const signedEntitlements = validSignedEntitlements();
    const profileEntitlements = validProfileEntitlements();
    assert.deepEqual(
      parseCodesignEntitlements(codesignEntitlements(signedEntitlements)),
      signedEntitlements
    );
    assert.deepEqual(
      validateEntitlementParity(signedEntitlements, profileEntitlements),
      {
        applicationIdentifier: EXPECTED_APPLICATION_IDENTIFIER,
        teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
        getTaskAllow: true,
        distribution: 'development',
        pushEnvironment: 'development',
        keychainAccessGroups: [EXPECTED_APPLICATION_IDENTIFIER],
        keychainAccessGroupSource: 'implicit-application-identifier',
      }
    );
    for (const key of Object.keys(signedEntitlements)) {
      const profile = structuredClone(profileEntitlements);
      profile[key] =
        key === 'get-task-allow' ? false : `wrong-${String(profile[key])}`;
      assert.throws(
        () => validateEntitlementParity(signedEntitlements, profile),
        new RegExp(key.replaceAll('-', '\\-'))
      );
    }
    assert.throws(
      () =>
        validateEntitlementParity(
          { ...signedEntitlements, 'aps-environment': 'production' },
          profileEntitlements
        ),
      /aps-environment/
    );
  });

  it('keeps special dictionary keys visible to entitlement parity checks', () => {
    const parsed = parseCodesignEntitlements(
      [
        codesignEntitlements(),
        '\t[Key] __proto__',
        '\t[Value]',
        '\t\t[Array]',
        '\t\t\t[String] unexpected-entitlement',
      ].join('\n')
    );

    assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
    assert.equal(Object.hasOwn(parsed, '__proto__'), true);
    assert.deepEqual(parsed.__proto__, ['unexpected-entitlement']);
    assert.throws(
      () => validateEntitlementParity(parsed, validProfileEntitlements()),
      /Signed entitlement __proto__ is not granted identically/
    );
  });

  it('requires production APNs and beta reports for App Store signatures', () => {
    const signedEntitlements = {
      ...validSignedEntitlements(),
      'aps-environment': 'production',
      'beta-reports-active': true,
      'get-task-allow': false,
    };
    const profileEntitlements = {
      ...signedEntitlements,
      'keychain-access-groups': [`${EXPECTED_TEAM_IDENTIFIER}.*`],
    };
    assert.equal(
      validateEntitlementParity(signedEntitlements, profileEntitlements)
        .distribution,
      'app-store'
    );
    assert.throws(
      () =>
        validateEntitlementParity(
          { ...signedEntitlements, 'beta-reports-active': false },
          { ...profileEntitlements, 'beta-reports-active': false }
        ),
      /TestFlight beta entitlement/
    );
  });

  it('accepts production APNs release-testing signatures without TestFlight', () => {
    const signedEntitlements = {
      ...validSignedEntitlements(),
      'aps-environment': 'production',
      'get-task-allow': false,
    };
    const profileEntitlements = {
      ...signedEntitlements,
      'keychain-access-groups': [`${EXPECTED_TEAM_IDENTIFIER}.*`],
    };
    assert.equal(
      validateEntitlementParity(signedEntitlements, profileEntitlements)
        .distribution,
      'release-testing'
    );
    assert.throws(
      () =>
        validateEntitlementParity(
          { ...signedEntitlements, 'beta-reports-active': false },
          { ...profileEntitlements, 'beta-reports-active': false }
        ),
      /must not carry a TestFlight beta entitlement/
    );
  });

  it('rejects team-wide keychain claims but accepts one app-specific claim', () => {
    const profileEntitlements = validProfileEntitlements();
    assert.equal(
      validateEntitlementParity(
        {
          ...validSignedEntitlements(),
          'keychain-access-groups': [EXPECTED_APPLICATION_IDENTIFIER],
        },
        profileEntitlements
      ).keychainAccessGroupSource,
      'explicit-app-identifier'
    );
    assert.throws(
      () =>
        validateEntitlementParity(
          {
            ...validSignedEntitlements(),
            'keychain-access-groups': [`${EXPECTED_TEAM_IDENTIFIER}.*`],
          },
          profileEntitlements
        ),
      /absent or limited to the app identifier/
    );
    assert.throws(
      () =>
        validateEntitlementParity(validSignedEntitlements(), {
          ...profileEntitlements,
          'keychain-access-groups': ['OTHERTEAM.*'],
        }),
      /does not authorize/
    );
    assert.throws(
      () =>
        validateEntitlementParity(validSignedEntitlements(), {
          ...profileEntitlements,
          'keychain-access-groups': ['*'],
        }),
      /does not authorize/
    );
  });

  it('pins development profile team, app id, expiration, APNs, and device', () => {
    const valid = {
      teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
      applicationIdentifier: EXPECTED_APPLICATION_IDENTIFIER,
      expirationDate: '2099-08-03T17:36:03Z',
      provisionedDevices: [EXPECTED_DEVICE_UDID],
      entitlements: validProfileEntitlements(),
    };
    assert.equal(
      validateProvisioningProfile(
        valid,
        EXPECTED_TEAM_IDENTIFIER,
        new Date('2026-07-28T00:00:00Z')
      ).teamIdentifier,
      EXPECTED_TEAM_IDENTIFIER
    );
    assert.throws(
      () =>
        validateProvisioningProfile(
          { ...valid, teamIdentifier: 'OTHERTEAM1' },
          EXPECTED_TEAM_IDENTIFIER
        ),
      /team/
    );
    assert.throws(
      () =>
        validateProvisioningProfile(
          { ...valid, expirationDate: '2020-01-01T00:00:00Z' },
          EXPECTED_TEAM_IDENTIFIER
        ),
      /expired/
    );
    assert.throws(
      () =>
        validateProvisioningProfile(
          { ...valid, provisionedDevices: ['OTHER'] },
          EXPECTED_TEAM_IDENTIFIER
        ),
      new RegExp(EXPECTED_DEVICE_UDID)
    );
  });

  it('accepts only a production APNs TestFlight App Store profile', () => {
    const valid = {
      teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
      applicationIdentifier: EXPECTED_APPLICATION_IDENTIFIER,
      expirationDate: '2099-08-03T17:36:03Z',
      provisionedDevices: undefined,
      entitlements: {
        ...validProfileEntitlements(),
        'aps-environment': 'production',
        'beta-reports-active': true,
        'get-task-allow': false,
      },
    };
    assert.deepEqual(
      validateProvisioningProfile(
        valid,
        EXPECTED_TEAM_IDENTIFIER,
        new Date('2026-07-28T00:00:00Z')
      ),
      {
        distribution: 'app-store',
        expiration: new Date('2099-08-03T17:36:03Z'),
        provisionedDevice: null,
        teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
      }
    );
    assert.throws(
      () =>
        validateProvisioningProfile(
          {
            ...valid,
            entitlements: {
              ...valid.entitlements,
              'aps-environment': 'development',
            },
          },
          EXPECTED_TEAM_IDENTIFIER
        ),
      /production APNs/
    );
  });

  it('pins release-testing production APNs to the physical iPhone', () => {
    const valid = {
      teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
      applicationIdentifier: EXPECTED_APPLICATION_IDENTIFIER,
      expirationDate: '2099-08-03T17:36:03Z',
      provisionedDevices: [EXPECTED_DEVICE_UDID],
      entitlements: {
        ...validProfileEntitlements(),
        'aps-environment': 'production',
        'get-task-allow': false,
      },
    };
    assert.deepEqual(
      validateProvisioningProfile(
        valid,
        EXPECTED_TEAM_IDENTIFIER,
        new Date('2026-07-28T00:00:00Z')
      ),
      {
        distribution: 'release-testing',
        expiration: new Date('2099-08-03T17:36:03Z'),
        provisionedDevice: EXPECTED_DEVICE_UDID,
        teamIdentifier: EXPECTED_TEAM_IDENTIFIER,
      }
    );
    assert.throws(
      () =>
        validateProvisioningProfile(
          { ...valid, provisionedDevices: ['OTHER'] },
          EXPECTED_TEAM_IDENTIFIER
        ),
      /Release-testing profile/
    );
  });

  it('parses profile certificates and uniquely matches the signing leaf by SHA-256', () => {
    const leaf = Buffer.from('realistic leaf DER fixture');
    const profileCertificates = parseDeveloperCertificates(
      `<plist><array><data>${leaf.toString('base64')}</data></array></plist>`
    );
    assert.deepEqual(validateSigningCertificate(leaf, profileCertificates), {
      certificateMatched: true,
    });
    assert.throws(
      () => parseDeveloperCertificates('<plist><array /></plist>'),
      /no developer certificates/
    );
    assert.throws(
      () => validateSigningCertificate(leaf, [leaf, Buffer.from(leaf)]),
      /not uniquely present/
    );
    assert.throws(
      () => validateSigningCertificate(leaf, [Buffer.from('different cert')]),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_CERTIFICATE');
        assert.doesNotMatch(error.message, /realistic leaf DER fixture/);
        return true;
      }
    );
  });
});
