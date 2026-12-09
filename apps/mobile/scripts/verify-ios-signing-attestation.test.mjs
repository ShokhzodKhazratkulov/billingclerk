import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import {
  APP_BUNDLE_ID,
  EXPECTED_APPLICATION_IDENTIFIER,
  EXPECTED_BUILD_NUMBER,
  EXPECTED_CALLBACK_SCHEME,
  EXPECTED_DEVICE_UDID,
  EXPECTED_MARKETING_VERSION,
  EXPECTED_TEAM_IDENTIFIER,
  attestDeviceReleaseApp,
} from './verify-ios-signing.mjs';
import {
  codesignEntitlements,
  validProfileEntitlements,
  validSignatureDetails,
  validSignedEntitlements,
} from './verify-ios-signing-test-fixtures.mjs';
import { decodeProvisioningProfile } from './verify-ios-profile.mjs';

describe('complete signing attestation command sequence', () => {
  it('reads the device allowlist for a release-testing profile', async () => {
    const profileEntitlements = {
      ...validProfileEntitlements(),
      'aps-environment': 'production',
      'get-task-allow': false,
    };
    const extractedKeys = [];
    const result = await decodeProvisioningProfile(
      '/tmp/release-testing.mobileprovision',
      '/tmp/release-testing.plist',
      async (command, args) => {
        if (command === '/usr/bin/security') {
          return { stdout: '', stderr: '' };
        }
        if (command === '/usr/bin/plutil' && args[0] === '-extract') {
          extractedKeys.push(args[1]);
          const values = {
            'TeamIdentifier.0': EXPECTED_TEAM_IDENTIFIER,
            'Entitlements.application-identifier':
              EXPECTED_APPLICATION_IDENTIFIER,
            ExpirationDate: '2099-08-03T17:36:03Z',
            ProvisionedDevices: JSON.stringify([EXPECTED_DEVICE_UDID]),
            Entitlements: JSON.stringify(profileEntitlements),
            DeveloperCertificates:
              '<plist><array><data>bGVhZg==</data></array></plist>',
          };
          return { stdout: values[args[1]], stderr: '' };
        }
        throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
      }
    );
    assert.deepEqual(result.provisionedDevices, [EXPECTED_DEVICE_UDID]);
    assert.equal(extractedKeys.includes('ProvisionedDevices'), true);
  });

  it('preserves an attestation failure when temp cleanup also fails', async () => {
    const primaryCause = new Error('plutil could not read Info.plist');
    const cleanupCause = Object.assign(
      new Error('temporary directory cleanup denied'),
      { code: 'EACCES' }
    );
    await assert.rejects(
      attestDeviceReleaseApp('/tmp/BillingClerk.app', {
        accessImpl: async () => {},
        execFileImpl: async () => {
          throw primaryCause;
        },
        mkdtempImpl: async () => '/tmp/billingclerk-signing-fixture',
        rmImpl: async () => {
          throw cleanupCause;
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SUBPROCESS_FAILED');
        assert.equal(error.cause, primaryCause);
        assert.equal(error.cleanupCause, cleanupCause);
        return true;
      }
    );
  });

  it('explains that security cms needs a normal keychain-capable Terminal', async () => {
    await assert.rejects(
      attestDeviceReleaseApp('/tmp/BillingClerk.app', {
        accessImpl: async () => {},
        execFileImpl: async (command, args) => {
          if (command === '/usr/bin/plutil' && args[0] === '-convert') {
            return {
              stdout: JSON.stringify({
                CFBundleIdentifier: APP_BUNDLE_ID,
                CFBundleExecutable: 'BillingClerk',
                CFBundleShortVersionString: EXPECTED_MARKETING_VERSION,
                CFBundleVersion: EXPECTED_BUILD_NUMBER,
                DTPlatformName: 'iphoneos',
                CFBundleURLTypes: [
                  { CFBundleURLSchemes: ['billingclerk', APP_BUNDLE_ID] },
                ],
              }),
              stderr: '',
            };
          }
          if (command === '/usr/bin/codesign' && args[0] === '-dv') {
            return { stdout: '', stderr: validSignatureDetails() };
          }
          if (command === '/usr/bin/codesign' && args[0] === '--verify') {
            return { stdout: '', stderr: '' };
          }
          if (command === '/usr/bin/lipo') {
            return { stdout: 'arm64', stderr: '' };
          }
          if (command === '/usr/bin/security') {
            throw new Error('problem decoding');
          }
          throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_PROFILE_DECODE');
        assert.match(error.message, /normal Terminal session with keychain access/);
        return true;
      }
    );
  });

  it('uses security cms plus strict codesign with bounded subprocesses', async () => {
    const appPath = '/tmp/BillingClerk.app';
    const leafCertificate = Buffer.from('leaf certificate bytes');
    const signedEntitlements = validSignedEntitlements();
    const profileEntitlements = validProfileEntitlements();
    const commands = [];
    const execFileImpl = async (command, args, options) => {
      commands.push({ command, args, options });
      assert.ok(options.timeout > 0);
      if (command === '/usr/bin/plutil' && args[0] === '-convert') {
        return {
          stdout: JSON.stringify({
            CFBundleIdentifier: APP_BUNDLE_ID,
            CFBundleExecutable: 'BillingClerk',
            CFBundleShortVersionString: EXPECTED_MARKETING_VERSION,
            CFBundleVersion: EXPECTED_BUILD_NUMBER,
            DTPlatformName: 'iphoneos',
            CFBundleURLTypes: [
              { CFBundleURLSchemes: ['billingclerk', APP_BUNDLE_ID] },
            ],
          }),
          stderr: '',
        };
      }
      if (command === '/usr/bin/security') {
        assert.deepEqual(args.slice(0, 4), [
          'cms',
          '-D',
          '-i',
          `${appPath}/embedded.mobileprovision`,
        ]);
        assert.equal(args[4], '-o');
        return { stdout: '', stderr: '' };
      }
      if (command === '/usr/bin/plutil' && args[0] === '-extract') {
        const values = {
          'TeamIdentifier.0': EXPECTED_TEAM_IDENTIFIER,
          'Entitlements.application-identifier':
            EXPECTED_APPLICATION_IDENTIFIER,
          ExpirationDate: '2099-08-03T17:36:03Z',
          ProvisionedDevices: JSON.stringify([EXPECTED_DEVICE_UDID]),
          Entitlements: JSON.stringify(profileEntitlements),
          DeveloperCertificates:
            `<plist><array><data>${leafCertificate.toString('base64')}</data></array></plist>`,
        };
        return { stdout: values[args[1]], stderr: '' };
      }
      if (command === '/usr/bin/lipo') {
        return { stdout: 'arm64', stderr: '' };
      }
      if (command === '/usr/bin/codesign' && args[0] === '-dv') {
        return { stdout: '', stderr: validSignatureDetails() };
      }
      if (command === '/usr/bin/codesign' && args[0] === '--verify') {
        assert.deepEqual(args.slice(0, 3), ['--verify', '--deep', '--strict']);
        return { stdout: '', stderr: '' };
      }
      if (command === '/usr/bin/codesign' && args.includes('--entitlements')) {
        return {
          stdout: codesignEntitlements(signedEntitlements),
          stderr: 'Executable=hidden',
        };
      }
      if (
        command === '/usr/bin/codesign' &&
        args.some((arg) => arg.startsWith('--extract-certificates='))
      ) {
        const prefix = args
          .find((arg) => arg.startsWith('--extract-certificates='))
          .slice('--extract-certificates='.length);
        await writeFile(`${prefix}0`, leafCertificate);
        return { stdout: '', stderr: 'Executable=hidden' };
      }
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
    };
    const result = await attestDeviceReleaseApp(appPath, {
      execFileImpl,
      accessImpl: async () => {},
    });
    assert.equal(result.callbackScheme, EXPECTED_CALLBACK_SCHEME);
    assert.equal(result.artifactIdentity.cdHash, 'a'.repeat(40));
    assert.equal(result.certificateEvidence.certificateMatched, true);
    assert.equal(result.entitlementEvidence.getTaskAllow, true);
    assert.equal(result.distribution, 'development');
    assert.equal(result.provisionedDevice, EXPECTED_DEVICE_UDID);
    assert.equal(
      result.entitlementEvidence.keychainAccessGroupSource,
      'implicit-application-identifier'
    );
    assert.equal(
      commands.some(({ command }) => command.includes('openssl')),
      false
    );
  });
});
