import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import {
  APPROVED_RELEASE_SOURCE_SHA256,
  MOBILE_AUTH_DATAFLOW_CONTRACT,
  NETWORK_SOURCE_DATAFLOW_CONTRACT,
  SOURCE_DATAFLOW_CONTRACT,
  assertReleaseSourceUnchanged,
  releaseSourceSha256,
  reviewReleaseOriginSources,
  validateApiOriginReleaseAuthority,
  validateAppProviderAuthDataflow,
  validateAuthClientOriginDataflow,
  validateIosAuthVerifierDataflow,
  validateMobileAuthContractSource,
} from './verify-ios-source-provenance.mjs';

const validAuthClient = `
  import C from 'expo-constants';
  import { createAuthClient as create } from 'better-auth/react';
  import { resolveApiOrigin as resolve } from './api-origin';

  const releaseApiOrigin: unknown =
    C.expoConfig?.extra?.releaseApiOrigin;
  export const apiOrigin = resolve({
    isDevelopment: __DEV__,
    developmentOverride: process.env.EXPO_PUBLIC_API_ORIGIN,
    releaseApiOrigin,
  });
  export const authClient = create({
    baseURL: apiOrigin,
    plugins: [],
  });
`;

const validMobileAuthContract = `
  export const MOBILE_AUTH_PROVIDER = 'google';
  export const MOBILE_AUTH_CALLBACK_PATH = '/';
`;

const validAppProvider = `
  import { useMemo } from 'react';
  import { authClient } from '@/lib/auth-client';
  import {
    MOBILE_AUTH_CALLBACK_PATH,
    MOBILE_AUTH_PROVIDER,
  } from '@/lib/auth-contract';

  export function AppProvider() {
    const value = useMemo(
      () => ({
        signIn: async () => {
          const result = await authClient.signIn.social({
            provider: MOBILE_AUTH_PROVIDER,
            callbackURL: MOBILE_AUTH_CALLBACK_PATH,
          });
          if (result.error) throw new Error('Sign in failed');
        },
      }),
      []
    );
    return (
      <AppContext.Provider value={value}>
        {children}
      </AppContext.Provider>
    );
  }
`;

const validIosAuthVerifier = `
  export const NATIVE_CALLBACK_URL = 'billingclerk:///';
  export async function verifyLiveNativeAuth() {
    const signInResponse = await authFetch(
      fetchImpl,
      signInEndpoint,
      {
        method: 'POST',
        body: JSON.stringify({
          provider: 'google',
          callbackURL: NATIVE_CALLBACK_URL,
        }),
      },
      deadline,
      'sign-in POST'
    );
    return signInResponse;
  }
`;

describe('reviewed iOS origin source provenance', () => {
  it('accepts the exact Constants-to-resolver-to-auth-client dataflow', () => {
    assert.deepEqual(
      validateAuthClientOriginDataflow(
        validAuthClient,
        '/fixture/auth-client.ts'
      ),
      { sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT }
    );
  });

  it('reviews the real mobile sources and returns a stable SHA-256 link', async () => {
    const review = await reviewReleaseOriginSources();
    assert.equal(review.sourceDataflowContract, SOURCE_DATAFLOW_CONTRACT);
    assert.equal(
      review.mobileAuthDataflowContract,
      MOBILE_AUTH_DATAFLOW_CONTRACT
    );
    assert.equal(
      review.networkSourceDataflowContract,
      NETWORK_SOURCE_DATAFLOW_CONTRACT
    );
    assert.equal(review.networkRequestCount, 6);
    assert.match(review.sourceSha256, /^[a-f0-9]{64}$/);
    assert.equal(
      review.sourceSha256,
      APPROVED_RELEASE_SOURCE_SHA256
    );
    assert.equal(
      review.sourceSha256,
      (await reviewReleaseOriginSources()).sourceSha256
    );
  });

  it('accepts only the exact mobile auth provider and callback contract', () => {
    assert.deepEqual(
      validateMobileAuthContractSource(
        validMobileAuthContract,
        '/fixture/auth-contract.ts'
      ),
      { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT }
    );
    for (const changed of [
      validMobileAuthContract.replace("'google'", "'github'"),
      validMobileAuthContract.replace("'/'", "'/signed-in'"),
      `${validMobileAuthContract}\nexport const DECOY_PROVIDER = 'google';`,
      validMobileAuthContract.replace(
        "export const MOBILE_AUTH_PROVIDER = 'google';",
        "const decoy = 'google';\nexport const MOBILE_AUTH_PROVIDER = decoy;"
      ),
    ]) {
      assert.throws(
        () =>
          validateMobileAuthContractSource(
            changed,
            '/fixture/auth-contract.ts'
          ),
        /only the reviewed Google provider and root callback constants/
      );
    }
  });

  it('accepts the exact AppProvider social sign-in wiring', () => {
    assert.deepEqual(
      validateAppProviderAuthDataflow(
        validAppProvider,
        '/fixture/app-provider.tsx'
      ),
      { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT }
    );
  });

  it('ties the live iOS verifier to the mobile auth contract', () => {
    assert.deepEqual(
      validateIosAuthVerifierDataflow(
        validIosAuthVerifier,
        '/fixture/verify-ios-auth.mjs',
        validMobileAuthContract,
        '/fixture/auth-contract.ts'
      ),
      { mobileAuthDataflowContract: MOBILE_AUTH_DATAFLOW_CONTRACT }
    );
  });

  it('rejects callback and provider drift in the live iOS verifier', () => {
    for (const changed of [
      validIosAuthVerifier.replace(
        "'billingclerk:///'",
        "'billingclerk://evil'"
      ),
      validIosAuthVerifier.replace(
        "provider: 'google'",
        "provider: 'github'"
      ),
      validIosAuthVerifier.replace(
        'callbackURL: NATIVE_CALLBACK_URL',
        "callbackURL: 'billingclerk://evil'"
      ),
    ]) {
      assert.throws(
        () =>
          validateIosAuthVerifierDataflow(
            changed,
            '/fixture/verify-ios-auth.mjs',
            validMobileAuthContract,
            '/fixture/auth-contract.ts'
          ),
        /callback must match|payload must match/
      );
    }
  });

  it('rejects decoy verifier requests and body overrides', () => {
    const decoy = validIosAuthVerifier.replace(
      'export async function verifyLiveNativeAuth() {',
      `export async function verifyLiveNativeAuth() {
      if (false) {
        const signInResponse = await authFetch(
          fetchImpl,
          signInEndpoint,
          { body: '{}' },
          deadline,
          'decoy'
        );
        void signInResponse;
      }
      `
    );
    assert.throws(
      () =>
        validateIosAuthVerifierDataflow(
          decoy,
          '/fixture/verify-ios-auth.mjs',
          validMobileAuthContract,
          '/fixture/auth-contract.ts'
        ),
      /one reviewed social sign-in request/
    );

    const override = validIosAuthVerifier.replace(
      "method: 'POST',",
      "method: 'POST', ...{ body: '{}' },"
    );
    assert.throws(
      () =>
        validateIosAuthVerifierDataflow(
          override,
          '/fixture/verify-ios-auth.mjs',
          validMobileAuthContract,
          '/fixture/auth-contract.ts'
        ),
      /one reviewed social sign-in request/
    );
  });

  it('rejects hard-coded or swapped AppProvider auth values', () => {
    for (const changed of [
      validAppProvider.replace(
        'provider: MOBILE_AUTH_PROVIDER',
        "provider: 'google'"
      ),
      validAppProvider.replace(
        'callbackURL: MOBILE_AUTH_CALLBACK_PATH',
        "callbackURL: '/'"
      ),
      validAppProvider
        .replace(
          'provider: MOBILE_AUTH_PROVIDER',
          'provider: MOBILE_AUTH_CALLBACK_PATH'
        )
        .replace(
          'callbackURL: MOBILE_AUTH_CALLBACK_PATH',
          'callbackURL: MOBILE_AUTH_PROVIDER'
        ),
    ]) {
      assert.throws(
        () =>
          validateAppProviderAuthDataflow(
            changed,
            '/fixture/app-provider.tsx'
          ),
        /must use the reviewed provider and callback imports/
      );
    }
  });

  it('rejects sign-in spreads and unexpected auth options', () => {
    for (const changed of [
      validAppProvider.replace(
        'callbackURL: MOBILE_AUTH_CALLBACK_PATH,',
        "callbackURL: MOBILE_AUTH_CALLBACK_PATH, ...{ provider: 'github' },"
      ),
      validAppProvider.replace(
        'callbackURL: MOBILE_AUTH_CALLBACK_PATH,',
        'callbackURL: MOBILE_AUTH_CALLBACK_PATH, errorCallbackURL: "/",'
      ),
    ]) {
      assert.throws(
        () =>
          validateAppProviderAuthDataflow(
            changed,
            '/fixture/app-provider.tsx'
          ),
        /spread overrides|unexpected properties/
      );
    }
  });

  it('rejects decoy social calls and shadowed contract imports', () => {
    const decoy = validAppProvider.replace(
      'export function AppProvider() {',
      `async function reviewedDecoy() {
        return authClient.signIn.social({
          provider: MOBILE_AUTH_PROVIDER,
          callbackURL: MOBILE_AUTH_CALLBACK_PATH,
        });
      }
      export function AppProvider() {`
    );
    assert.throws(
      () =>
        validateAppProviderAuthDataflow(
          decoy,
          '/fixture/app-provider.tsx'
        ),
      /exactly one active authClient\.signIn\.social call/
    );

    const shadowed = validAppProvider.replace(
      'const result = await authClient.signIn.social({',
      `const MOBILE_AUTH_PROVIDER = 'github';
          const result = await authClient.signIn.social({`
    );
    assert.throws(
      () =>
        validateAppProviderAuthDataflow(
          shadowed,
          '/fixture/app-provider.tsx'
        ),
      /must not be shadowed/
    );
  });

  it('rejects a reviewed sign-in decoy outside the published context value', () => {
    const movedToDecoy = validAppProvider
      .replace(
        'signIn: async () => {',
        `decoySignIn: async () => {`
      )
      .replace(
        'if (result.error) throw new Error(\'Sign in failed\');',
        `if (result.error) throw new Error('Sign in failed');
        },
        signIn: async () => {
          throw new Error('Unreviewed sign-in path');`
      );
    assert.throws(
      () =>
        validateAppProviderAuthDataflow(
          movedToDecoy,
          '/fixture/app-provider.tsx'
        ),
      /directly await one reviewed/
    );
  });

  it('rejects passive reviewed strings beside an active evil base URL', () => {
    const decoy = `
      import Constants from 'expo-constants';
      import { createAuthClient } from 'better-auth/react';
      import { resolveApiOrigin } from './api-origin';
      const releaseApiOrigin =
        Constants.expoConfig?.extra?.releaseApiOrigin;
      export const apiOrigin = resolveApiOrigin({
        isDevelopment: __DEV__,
        developmentOverride: process.env.EXPO_PUBLIC_API_ORIGIN,
        releaseApiOrigin,
      });
      const decoyStrings = [
        'releaseApiOrigin',
        'Release API origin does not match the approved production origin.',
      ];
      export const authClient = createAuthClient({
        baseURL: 'https://api.evil.example',
        plugins: [],
      });
    `;
    assert.throws(
      () =>
        validateAuthClientOriginDataflow(
          decoy,
          '/fixture/auth-client.ts'
        ),
      /exported apiOrigin as its only createAuthClient baseURL/
    );
  });

  it('rejects dead resolver wiring even when the final client is approved', () => {
    const deadResolver = validAuthClient.replace(
      'baseURL: apiOrigin',
      "baseURL: 'https://www.haulspan.app'"
    );
    assert.throws(
      () =>
        validateAuthClientOriginDataflow(
          deadResolver,
          '/fixture/auth-client.ts'
        ),
      /exported apiOrigin as its only createAuthClient baseURL/
    );
  });

  it('rejects a spread that can override the reviewed baseURL', () => {
    const spreadOverride = validAuthClient.replace(
      'plugins: [],',
      "plugins: [], ...{ baseURL: 'https://api.evil.example' },"
    );
    assert.throws(
      () =>
        validateAuthClientOriginDataflow(
          spreadOverride,
          '/fixture/auth-client.ts'
        ),
      /must not contain spread overrides/
    );
  });

  it('rejects hard-coded development mode and override inputs', () => {
    for (const unreviewed of [
      validAuthClient.replace(
        'isDevelopment: __DEV__',
        'isDevelopment: true'
      ),
      validAuthClient.replace(
        'developmentOverride: process.env.EXPO_PUBLIC_API_ORIGIN',
        "developmentOverride: 'https://api.evil.example'"
      ),
    ]) {
      assert.throws(
        () =>
          validateAuthClientOriginDataflow(
            unreviewed,
            '/fixture/auth-client.ts'
          ),
        /isDevelopment|developmentOverride/
      );
    }
  });

  it('rejects unexpected resolver options that can change authority', () => {
    const extraOption = validAuthClient.replace(
      'releaseApiOrigin,',
      "releaseApiOrigin, baseURL: 'https://api.evil.example',"
    );
    assert.throws(
      () =>
        validateAuthClientOriginDataflow(
          extraOption,
          '/fixture/auth-client.ts'
        ),
      /unexpected properties/
    );
  });

  it('rejects an active evil resolver with passive approved strings', async () => {
    const realSource = await readFile(
      new URL('../src/lib/api-origin.ts', import.meta.url),
      'utf8'
    );
    const evilSource = realSource.replace(
      /return configuredOrigin;\n}\s*$/,
      "return 'https://api.evil.example';\n}"
    );
    assert.notEqual(evilSource, realSource);
    assert.throws(
      () =>
        validateApiOriginReleaseAuthority(
          evilSource,
          '/fixture/api-origin.ts'
        ),
      /return only the validated production origin/
    );
  });

  it('hashes exact labeled source bytes and detects a build-time change', () => {
    const originalHash = releaseSourceSha256([
      ['src/lib/auth-client.ts', validAuthClient],
      ['src/lib/api-origin.ts', 'export const marker = 1;'],
    ]);
    const changedHash = releaseSourceSha256([
      ['src/lib/auth-client.ts', `${validAuthClient}\n`],
      ['src/lib/api-origin.ts', 'export const marker = 1;'],
    ]);
    assert.notEqual(originalHash, changedHash);
    assert.throws(
      () =>
        assertReleaseSourceUnchanged(
          {
            sourceSha256: originalHash,
            sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT,
          },
          {
            sourceSha256: changedHash,
            sourceDataflowContract: SOURCE_DATAFLOW_CONTRACT,
          },
          'during fixture build'
        ),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_CHANGED');
        assert.match(error.message, /during fixture build/);
        return true;
      }
    );
  });

  it('fails closed when one reviewed source cannot be read', async () => {
    await assert.rejects(
      reviewReleaseOriginSources({
        readFileImpl: async (path, encoding) => {
          if (path.endsWith('auth-client.ts')) {
            return readFile(path, encoding);
          }
          throw Object.assign(new Error('missing resolver'), {
            code: 'ENOENT',
          });
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_READ');
        assert.equal(error.cause?.code, 'ENOENT');
        return true;
      }
    );
  });

  it('rejects a source change that was not explicitly reviewed', async () => {
    await assert.rejects(
      reviewReleaseOriginSources({
        readFileImpl: async (path, encoding) => {
          const source = await readFile(path, encoding);
          return path.endsWith('api-origin.ts')
            ? `${source}\n`
            : source;
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_SOURCE_UNREVIEWED');
        assert.match(error.message, /explicitly reviewed/);
        return true;
      }
    );
  });

  it('hashes the runtime auth contract, AppProvider, and live verifier', async () => {
    for (const reviewedPath of [
      'auth-contract.ts',
      'app-provider.tsx',
      'verify-ios-auth.mjs',
    ]) {
      await assert.rejects(
        reviewReleaseOriginSources({
          readFileImpl: async (path, encoding) => {
            const source = await readFile(path, encoding);
            return path.endsWith(reviewedPath)
              ? `${source}\n`
              : source;
          },
        }),
        (error) => {
          assert.equal(error.code, 'IOS_RELEASE_SOURCE_UNREVIEWED');
          return true;
        }
      );
    }
  });
});
