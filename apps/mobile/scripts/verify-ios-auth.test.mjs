import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';

import { formatErrorChain } from './release-guard-errors.mjs';
import {
  EXPECTED_GOOGLE_CLIENT_ID_SHA256,
  GOOGLE_CALLBACK_URL,
  NATIVE_CALLBACK_URL,
  NATIVE_EXPO_ORIGIN,
  authStateCookies,
  parseAuthorizationUrl,
  verifyLiveNativeAuth,
} from './verify-ios-auth.mjs';
import { APPROVED_API_ORIGIN } from './verify-ios-origin.mjs';

const fixtureClientId =
  '123456789012-abcdefghijklmnopqrstuvwxyz0123456789.apps.googleusercontent.com';
const fixtureClientIdHash = createHash('sha256')
  .update(fixtureClientId)
  .digest('hex');

function validGoogleAuthorizationUrl(overrides = {}) {
  const values = {
    response_type: 'code',
    client_id: fixtureClientId,
    state: 'A'.repeat(32),
    code_challenge: 'B'.repeat(43),
    code_challenge_method: 'S256',
    redirect_uri: GOOGLE_CALLBACK_URL,
    scope: 'openid email profile',
    include_granted_scopes: 'true',
    ...overrides,
  };
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  for (const [key, value] of Object.entries(values)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

function responseWithCookies(
  body,
  { status = 200, headers = {}, cookies = [] } = {}
) {
  const responseHeaders = new Headers(headers);
  for (const cookie of cookies) responseHeaders.append('set-cookie', cookie);
  return new Response(body, { status, headers: responseHeaders });
}

function signInResponse(
  authorizationUrl,
  cookie = signedStateCookie(authorizationUrl)
) {
  return responseWithCookies(
    JSON.stringify({ url: authorizationUrl, redirect: true }),
    {
      headers: { 'content-type': 'application/json; charset=utf-8' },
      cookies: ['unrelated=value; Path=/', cookie],
    }
  );
}

function proxyResponse(
  authorizationUrl,
  cookie = signedStateCookie(authorizationUrl),
  status = 302
) {
  return responseWithCookies('', {
    status,
    headers: { location: authorizationUrl },
    cookies: [cookie],
  });
}

function signedStateCookie(authorizationUrl, stateOverride) {
  const state =
    stateOverride ??
    new URL(authorizationUrl).searchParams.get('state');
  return `__Secure-better-auth.state=${state}.${'C'.repeat(43)}=; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function withCookieDomain(cookie, domain) {
  return cookie.replace('; Max-Age=', `; Domain=${domain}; Max-Age=`);
}
describe('pinned Google OAuth contract', () => {
  it('pins the production client hash and accepts an injected fixture hash', () => {
    assert.equal(
      EXPECTED_GOOGLE_CLIENT_ID_SHA256,
      'fdea27a31c4bd0ce2e3981b186ac5e661c57b168e519609979a89e9ee086cc7a'
    );
    const url = validGoogleAuthorizationUrl();
    assert.equal(
      parseAuthorizationUrl(
        { url, redirect: true },
        { expectedClientIdSha256: fixtureClientIdHash }
      ),
      url
    );
  });

  it('rejects wrong clients, undersized state/challenge, and invalid PKCE or redirect', () => {
    for (const [overrides, hash = fixtureClientIdHash] of [
      [{ client_id: 'NONE' }],
      [{}, '0'.repeat(64)],
      [{ state: 'A' }],
      [{ code_challenge: 'B' }],
      [{ code_challenge_method: 'plain' }],
      [{ redirect_uri: 'https://evil.example/callback' }],
    ]) {
      assert.throws(() =>
        parseAuthorizationUrl(
          {
            url: validGoogleAuthorizationUrl(overrides),
            redirect: true,
          },
          { expectedClientIdSha256: hash }
        )
      );
    }
  });

  it('rejects duplicates for every singleton OAuth parameter', () => {
    for (const key of [
      'response_type',
      'client_id',
      'state',
      'code_challenge',
      'code_challenge_method',
      'redirect_uri',
      'scope',
      'include_granted_scopes',
    ]) {
      const url = new URL(validGoogleAuthorizationUrl());
      url.searchParams.append(key, url.searchParams.get(key));
      assert.throws(
        () =>
          parseAuthorizationUrl(
            { url: url.toString(), redirect: true },
            { expectedClientIdSha256: fixtureClientIdHash }
          ),
        /exactly once/
      );
    }
  });

  it('requires exactly the openid, email, and profile scope set', () => {
    for (const scope of [
      'openid email',
      'openid profile',
      'email profile',
      'openid email profile https://www.googleapis.com/auth/gmail.readonly',
      'openid email email',
    ]) {
      assert.throws(
        () =>
          parseAuthorizationUrl(
            {
              url: validGoogleAuthorizationUrl({ scope }),
              redirect: true,
            },
            { expectedClientIdSha256: fixtureClientIdHash }
          ),
        /scope/
      );
    }
  });

  it('requires include_granted_scopes=true and rejects unknown parameters', () => {
    for (const url of [
      validGoogleAuthorizationUrl({ include_granted_scopes: 'false' }),
      validGoogleAuthorizationUrl({ include_granted_scopes: null }),
      `${validGoogleAuthorizationUrl()}&prompt=consent`,
    ]) {
      assert.throws(
        () =>
          parseAuthorizationUrl(
            { url, redirect: true },
            { expectedClientIdSha256: fixtureClientIdHash }
          ),
        /include_granted_scopes|unexpected parameter/
      );
    }
  });
});

describe('actual Better Auth Expo proxy flow', () => {
  it('parses a combined Set-Cookie header without splitting an Expires date', () => {
    const cookie = authStateCookies({
      get: (name) =>
        name === 'set-cookie'
          ? 'other=value; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Path=/, __Secure-better-auth.state=opaque%2Estate; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax'
          : null,
    });
    assert.deepEqual(cookie, {
      name: '__Secure-better-auth.state',
      kind: 'state',
      value: 'opaque.state',
      maxAge: 300,
    });
  });

  it('omits oauthState for .state and requires redirect plus cookie evidence', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const calls = [];
    const responses = [
      signInResponse(authorizationUrl),
      proxyResponse(authorizationUrl),
    ];
    const result = await verifyLiveNativeAuth({
      expectedClientIdSha256: fixtureClientIdHash,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return responses.shift();
      },
    });
    assert.equal(calls[0].url, `${APPROVED_API_ORIGIN}/api/auth/sign-in/social`);
    assert.equal(calls[0].init.headers['expo-origin'], NATIVE_EXPO_ORIGIN);
    assert.equal(calls[0].init.headers['x-skip-oauth-proxy'], 'true');
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      provider: 'google',
      callbackURL: NATIVE_CALLBACK_URL,
    });
    const proxyUrl = new URL(calls[1].url);
    assert.equal(proxyUrl.pathname, '/api/auth/expo-authorization-proxy');
    assert.equal(proxyUrl.searchParams.get('authorizationURL'), authorizationUrl);
    assert.equal(proxyUrl.searchParams.has('oauthState'), false);
    assert.equal(calls[1].init.redirect, 'manual');
    assert.deepEqual(result.proxy, {
      endpoint: `${APPROVED_API_ORIGIN}/api/auth/expo-authorization-proxy`,
      status: 302,
      location: authorizationUrl,
      stateCookieName: '__Secure-better-auth.state',
      oauthStateForwarded: false,
    });
  });

  it('forwards oauthState exactly when the installed Expo client would', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const oauthState = 'opaque-oauth-state-cookie';
    const responses = [
      signInResponse(
        authorizationUrl,
        `__Secure-better-auth.oauth_state=${oauthState}; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`
      ),
      proxyResponse(
        authorizationUrl,
        `__Secure-better-auth.oauth_state=${oauthState}; Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax`,
        303
      ),
    ];
    let proxyUrl;
    const result = await verifyLiveNativeAuth({
      expectedClientIdSha256: fixtureClientIdHash,
      fetchImpl: async (url) => {
        if (responses.length === 1) proxyUrl = new URL(url);
        return responses.shift();
      },
    });
    assert.equal(proxyUrl.searchParams.get('oauthState'), oauthState);
    assert.equal(result.proxy.oauthStateForwarded, true);
    assert.equal(result.proxy.status, 303);
  });

  it('fails missing, protected, or malformed proxy responses', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const invalidProxyResponses = [
      responseWithCookies('not found', { status: 404 }),
      responseWithCookies('<html>Protected</html>', { status: 401 }),
      responseWithCookies('', {
        status: 302,
        cookies: [signedStateCookie(authorizationUrl)],
      }),
      responseWithCookies('', {
        status: 302,
        headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth' },
        cookies: [signedStateCookie(authorizationUrl)],
      }),
      responseWithCookies('', {
        status: 302,
        headers: { location: authorizationUrl },
      }),
    ];
    for (const invalidProxyResponse of invalidProxyResponses) {
      const responses = [
        signInResponse(authorizationUrl),
        invalidProxyResponse,
      ];
      await assert.rejects(
        verifyLiveNativeAuth({
          expectedClientIdSha256: fixtureClientIdHash,
          fetchImpl: async () => responses.shift(),
        })
      );
    }
  });

  it('rejects a signed-shaped proxy cookie for an unrelated OAuth state', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const responses = [
      signInResponse(authorizationUrl),
      proxyResponse(
        authorizationUrl,
        signedStateCookie(authorizationUrl, 'Z'.repeat(32))
      ),
    ];
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => responses.shift(),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_PROXY');
        assert.match(error.message, /expected by the Expo client flow/);
        return true;
      }
    );
  });

  it('rejects a different proxy signature for the same OAuth state', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const differentSignature = signedStateCookie(authorizationUrl).replace(
      'C'.repeat(43),
      'D'.repeat(43)
    );
    const responses = [
      signInResponse(authorizationUrl),
      proxyResponse(authorizationUrl, differentSignature),
    ];
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => responses.shift(),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_PROXY');
        assert.match(error.message, /expected by the Expo client flow/);
        return true;
      }
    );
  });

  it('rejects an unrelated state cookie from the sign-in POST', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          signInResponse(
            authorizationUrl,
            signedStateCookie(authorizationUrl, 'Z'.repeat(32))
          ),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        return true;
      }
    );
  });

  it('rejects browser-ineligible state-cookie attributes', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const withoutSecure = signedStateCookie(authorizationUrl).replace(
      '; Secure',
      ''
    );
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          signInResponse(authorizationUrl, withoutSecure),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        assert.match(
          error.message,
          /Secure, HttpOnly, Path=\/, and SameSite=Lax/
        );
        return true;
      }
    );
  });

  it('rejects a Domain attribute on the initial host-only state cookie', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const domainCookie = withCookieDomain(
      signedStateCookie(authorizationUrl),
      'www.haulspan.app'
    );
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          signInResponse(authorizationUrl, domainCookie),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        assert.match(error.message, /host-only/);
        return true;
      }
    );
  });

  it('rejects a Domain attribute on the proxy host-only state cookie', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const responses = [
      signInResponse(authorizationUrl),
      proxyResponse(
        authorizationUrl,
        withCookieDomain(
          signedStateCookie(authorizationUrl),
          '.haulspan.app'
        )
      ),
    ];
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => responses.shift(),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        assert.match(error.message, /host-only/);
        return true;
      }
    );
  });

  it('rejects absent or expired state-cookie Max-Age', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    for (const invalidCookie of [
      signedStateCookie(authorizationUrl).replace('; Max-Age=300', ''),
      signedStateCookie(authorizationUrl).replace(
        'Max-Age=300',
        'Max-Age=0'
      ),
    ]) {
      await assert.rejects(
        verifyLiveNativeAuth({
          expectedClientIdSha256: fixtureClientIdHash,
          fetchImpl: async () =>
            signInResponse(authorizationUrl, invalidCookie),
        }),
        (error) => {
          assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
          assert.match(error.message, /Max-Age must be 300 seconds/);
          return true;
        }
      );
    }
  });

  it('rejects an unprefixed Better Auth state cookie', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    const unprefixed = signedStateCookie(authorizationUrl).replace(
      '__Secure-',
      ''
    );
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          signInResponse(authorizationUrl, unprefixed),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        assert.match(error.message, /found 0/);
        return true;
      }
    );
  });

  it('fails when the sign-in response has no Better Auth state cookie', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          responseWithCookies(
            JSON.stringify({ url: authorizationUrl, redirect: true }),
            { headers: { 'content-type': 'application/json' } }
          ),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_COOKIE');
        return true;
      }
    );
  });
});

describe('auth deadlines and diagnostic causes', () => {
  it('hard-times out a transport that ignores AbortSignal', async () => {
    await assert.rejects(
      verifyLiveNativeAuth({
        timeoutMs: 15,
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => new Promise(() => {}),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_TIMEOUT');
        return true;
      }
    );
  });

  it('hard-times out a sign-in body reader that ignores AbortSignal', async () => {
    await assert.rejects(
      verifyLiveNativeAuth({
        timeoutMs: 15,
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => ({
          status: 200,
          url: '',
          headers: new Headers({ 'content-type': 'application/json' }),
          text: () => new Promise(() => {}),
        }),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_TIMEOUT');
        return true;
      }
    );
  });

  it('keeps one deadline through the proxy body read', async () => {
    const authorizationUrl = validGoogleAuthorizationUrl();
    let call = 0;
    await assert.rejects(
      verifyLiveNativeAuth({
        timeoutMs: 15,
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => {
          call += 1;
          if (call === 1) return signInResponse(authorizationUrl);
          return {
            status: 302,
            url: '',
            headers: new Headers({
              location: authorizationUrl,
              'set-cookie':
                signedStateCookie(authorizationUrl),
            }),
            text: () => new Promise(() => {}),
          };
        },
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_TIMEOUT');
        return true;
      }
    );
  });

  it('distinguishes malformed JSON from transport timeout', async () => {
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () =>
          responseWithCookies('{broken', {
            headers: { 'content-type': 'application/json' },
            cookies: [
              '__Secure-better-auth.state=opaque; Path=/; HttpOnly',
            ],
          }),
      }),
      (error) => {
        assert.equal(error.code, 'IOS_RELEASE_AUTH_MALFORMED_JSON');
        return true;
      }
    );
  });

  it('preserves an Undici-like nested cause and code for CLI output', async () => {
    const undiciCause = Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    });
    const fetchError = new TypeError('fetch failed', { cause: undiciCause });
    let received;
    await assert.rejects(
      verifyLiveNativeAuth({
        expectedClientIdSha256: fixtureClientIdHash,
        fetchImpl: async () => {
          throw fetchError;
        },
      }),
      (error) => {
        received = error;
        assert.equal(error.code, 'IOS_RELEASE_AUTH_TRANSPORT');
        assert.equal(error.cause, fetchError);
        return true;
      }
    );
    const formatted = formatErrorChain(received);
    assert.match(formatted, /\[IOS_RELEASE_AUTH_TRANSPORT\]/);
    assert.match(formatted, /fetch failed/);
    assert.match(formatted, /\[UND_ERR_CONNECT_TIMEOUT\]/);
  });
});
