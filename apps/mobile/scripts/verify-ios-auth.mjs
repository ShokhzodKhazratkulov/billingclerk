import { createHash } from 'node:crypto';
import {
  parseSetCookieHeader,
  splitSetCookieHeader,
} from 'better-auth/cookies';

import {
  ReleaseGuardError,
  isRecord,
  releaseError,
} from './release-guard-errors.mjs';
import { APPROVED_API_ORIGIN } from './verify-ios-origin.mjs';

export const NATIVE_CALLBACK_URL = 'billingclerk:///';
export const NATIVE_EXPO_ORIGIN = 'billingclerk://';
export const EXPECTED_GOOGLE_CLIENT_ID_SHA256 =
  'fdea27a31c4bd0ce2e3981b186ac5e661c57b168e519609979a89e9ee086cc7a';
export const GOOGLE_CALLBACK_URL =
  `${APPROVED_API_ORIGIN}/api/auth/callback/google`;

const AUTH_STATE_COOKIE_NAME =
  /^__Secure-better-auth\.(oauth_state|state)$/;
const BASE64URL_32 = /^[A-Za-z0-9_-]{32}$/;
const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const PADDED_BASE64_SHA256 = /^[A-Za-z0-9+/]{43}=$/;
const GOOGLE_CLIENT_ID_SHAPE =
  /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const GOOGLE_AUTH_PARAMETER_KEYS = new Set([
  'response_type',
  'client_id',
  'state',
  'code_challenge',
  'code_challenge_method',
  'redirect_uri',
  'scope',
  'include_granted_scopes',
]);

function singletonParameter(url, key) {
  const values = url.searchParams.getAll(key);
  if (values.length !== 1 || values[0].length === 0) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      `Google authorization URL must contain ${key} exactly once.`
    );
  }
  return values[0];
}

export function parseAuthorizationUrl(
  raw,
  { expectedClientIdSha256 = EXPECTED_GOOGLE_CLIENT_ID_SHA256 } = {}
) {
  if (!isRecord(raw)) {
    throw releaseError(
      'IOS_RELEASE_AUTH_JSON',
      'Auth preflight returned a JSON value instead of an object.'
    );
  }
  if ('code' in raw || 'error' in raw) {
    throw releaseError(
      'IOS_RELEASE_AUTH_JSON',
      'Auth preflight returned an error payload.'
    );
  }
  if (raw.redirect !== true) {
    throw releaseError(
      'IOS_RELEASE_AUTH_JSON',
      'Auth preflight did not authorize a redirect.'
    );
  }
  if (typeof raw.url !== 'string' || raw.url.length === 0) {
    throw releaseError(
      'IOS_RELEASE_AUTH_JSON',
      'Auth preflight did not return a non-empty authorization URL.'
    );
  }
  let authorizationUrl;
  try {
    authorizationUrl = new URL(raw.url);
  } catch (cause) {
    if (cause instanceof ReleaseGuardError) throw cause;
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Auth preflight returned an invalid authorization URL.',
      cause
    );
  }
  if (
    authorizationUrl.protocol !== 'https:' ||
    authorizationUrl.hostname !== 'accounts.google.com' ||
    authorizationUrl.port !== '' ||
    authorizationUrl.username !== '' ||
    authorizationUrl.password !== '' ||
    authorizationUrl.hash !== ''
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Auth preflight returned an unapproved Google authorization origin.'
    );
  }
  if (!/^\/o\/oauth2(?:\/v2)?\/auth\/?$/.test(authorizationUrl.pathname)) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Auth preflight returned a non-OAuth authorization path.'
    );
  }
  const queryKeys = [...authorizationUrl.searchParams.keys()];
  if (queryKeys.some((key) => !GOOGLE_AUTH_PARAMETER_KEYS.has(key))) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Google authorization URL contains an unexpected parameter.'
    );
  }
  if (singletonParameter(authorizationUrl, 'response_type') !== 'code') {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Google authorization response_type is not code.'
    );
  }
  const clientId = singletonParameter(authorizationUrl, 'client_id');
  if (
    !GOOGLE_CLIENT_ID_SHAPE.test(clientId) ||
    createHash('sha256').update(clientId).digest('hex') !==
      expectedClientIdSha256
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CLIENT',
      'Google authorization client_id is not the pinned production client.'
    );
  }
  if (!BASE64URL_32.test(singletonParameter(authorizationUrl, 'state'))) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_STATE',
      'Google authorization state is not 32-character base64url.'
    );
  }
  if (
    !BASE64URL_43.test(
      singletonParameter(authorizationUrl, 'code_challenge')
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_PKCE',
      'Google authorization code_challenge is not 43-character base64url.'
    );
  }
  if (
    singletonParameter(authorizationUrl, 'code_challenge_method') !== 'S256'
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_PKCE',
      'Google authorization code_challenge_method is not S256.'
    );
  }
  if (
    singletonParameter(authorizationUrl, 'redirect_uri') !==
    GOOGLE_CALLBACK_URL
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_REDIRECT',
      'Google authorization redirect_uri is not canonical.'
    );
  }
  if (
    singletonParameter(authorizationUrl, 'include_granted_scopes') !== 'true'
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_CONTRACT',
      'Google authorization include_granted_scopes is not true.'
    );
  }
  const scope = singletonParameter(authorizationUrl, 'scope');
  const scopes = scope.split(/\s+/);
  if (
    scope !== scope.trim() ||
    scopes.length !== 3 ||
    new Set(scopes).size !== 3 ||
    !['openid', 'email', 'profile'].every((required) =>
      scopes.includes(required)
    )
  ) {
    throw releaseError(
      'IOS_RELEASE_OAUTH_SCOPE',
      'Google authorization scope must contain only openid, email, and profile.'
    );
  }
  return authorizationUrl.toString();
}

function setCookieHeaderValues(headers) {
  const fromUndici =
    typeof headers?.getSetCookie === 'function'
      ? headers.getSetCookie()
      : [];
  if (fromUndici.length > 0) return fromUndici;
  const fromNodeFetch =
    typeof headers?.raw === 'function'
      ? headers.raw()?.['set-cookie']
      : undefined;
  if (Array.isArray(fromNodeFetch) && fromNodeFetch.length > 0) {
    return fromNodeFetch;
  }
  const combined = headers?.get?.('set-cookie');
  return combined ? splitSetCookieHeader(combined) : [];
}

export function authStateCookies(headers) {
  const cookies = [];
  try {
    for (const header of setCookieHeaderValues(headers)) {
      for (const [name, cookie] of parseSetCookieHeader(header)) {
        const match = name.match(AUTH_STATE_COOKIE_NAME);
        if (match) {
          const expectedMaxAge = match[1] === 'state' ? 300 : 600;
          if (
            cookie.secure !== true ||
            cookie.httponly !== true ||
            cookie.path !== '/' ||
            String(cookie.samesite).toLowerCase() !== 'lax' ||
            cookie.domain !== undefined
          ) {
            throw releaseError(
              'IOS_RELEASE_AUTH_COOKIE',
              'Auth state cookie must be host-only with Secure, HttpOnly, Path=/, and SameSite=Lax.'
            );
          }
          if (cookie['max-age'] !== expectedMaxAge) {
            throw releaseError(
              'IOS_RELEASE_AUTH_COOKIE',
              `Auth ${match[1]} cookie Max-Age must be ${expectedMaxAge} seconds.`
            );
          }
          cookies.push({
            name,
            kind: match[1],
            value: cookie.value,
            maxAge: cookie['max-age'],
          });
        }
      }
    }
  } catch (cause) {
    if (cause instanceof ReleaseGuardError) throw cause;
    throw releaseError(
      'IOS_RELEASE_AUTH_COOKIE',
      'Auth response contains malformed Set-Cookie data.',
      cause
    );
  }
  if (
    cookies.length !== 1 ||
    typeof cookies[0].value !== 'string' ||
    cookies[0].value.length === 0
  ) {
    throw releaseError(
      'IOS_RELEASE_AUTH_COOKIE',
      `Auth response must set exactly one Better Auth state cookie; found ${cookies.length}.`
    );
  }
  return cookies[0];
}

function validateSignedStateCookie(cookie, authorizationState, code, leg) {
  if (cookie.kind !== 'state') return;
  const separator = cookie.value.lastIndexOf('.');
  const cleartextState = cookie.value.slice(0, separator);
  const signature = cookie.value.slice(separator + 1);
  if (
    separator < 1 ||
    cleartextState !== authorizationState ||
    !PADDED_BASE64_SHA256.test(signature)
  ) {
    throw releaseError(
      code,
      `Native auth ${leg} state cookie is not bound to the authorization state.`
    );
  }
}

function createAuthDeadline(timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const timeoutError = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(
        releaseError(
          'IOS_RELEASE_AUTH_TIMEOUT',
          'Native auth verification exceeded its deadline.'
        )
      );
    }, timeoutMs);
  });
  return {
    controller,
    deadline: Date.now() + timeoutMs,
    timedOut: () => timedOut,
    wait: (promise) => Promise.race([promise, timeoutError]),
    clear: () => clearTimeout(timer),
  };
}

function assertWithinDeadline(deadline) {
  if (deadline.timedOut() || Date.now() > deadline.deadline) {
    throw releaseError(
      'IOS_RELEASE_AUTH_TIMEOUT',
      'Native auth verification exceeded its deadline.'
    );
  }
}

async function authFetch(fetchImpl, url, init, deadline, leg) {
  try {
    const response = await deadline.wait(
      fetchImpl(url, {
        ...init,
        signal: deadline.controller.signal,
      })
    );
    assertWithinDeadline(deadline);
    return response;
  } catch (cause) {
    if (
      cause instanceof ReleaseGuardError &&
      cause.code === 'IOS_RELEASE_AUTH_TIMEOUT'
    ) {
      throw cause;
    }
    if (deadline.timedOut() || deadline.controller.signal.aborted) {
      throw releaseError(
        'IOS_RELEASE_AUTH_TIMEOUT',
        `Native auth ${leg} timed out.`,
        cause
      );
    }
    throw releaseError(
      'IOS_RELEASE_AUTH_TRANSPORT',
      `Native auth ${leg} transport failed.`,
      cause
    );
  }
}

async function authResponseText(response, deadline, leg) {
  try {
    const text = await deadline.wait(response.text());
    assertWithinDeadline(deadline);
    return text;
  } catch (cause) {
    if (
      cause instanceof ReleaseGuardError &&
      cause.code === 'IOS_RELEASE_AUTH_TIMEOUT'
    ) {
      throw cause;
    }
    if (deadline.timedOut() || deadline.controller.signal.aborted) {
      throw releaseError(
        'IOS_RELEASE_AUTH_TIMEOUT',
        `Native auth ${leg} body timed out.`,
        cause
      );
    }
    throw releaseError(
      'IOS_RELEASE_AUTH_BODY',
      `Native auth ${leg} body could not be read.`,
      cause
    );
  }
}

function httpError(leg, response, responseText) {
  const detail = responseText.trim().slice(0, 240);
  return releaseError(
    'IOS_RELEASE_AUTH_HTTP',
    `Native auth ${leg} returned HTTP ${response.status}${
      detail ? `: ${detail}` : ''
    }.`
  );
}

export async function verifyLiveNativeAuth({
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  expectedClientIdSha256 = EXPECTED_GOOGLE_CLIENT_ID_SHA256,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw releaseError(
      'IOS_RELEASE_AUTH_TRANSPORT',
      'This Node.js runtime does not provide fetch.'
    );
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw releaseError(
      'IOS_RELEASE_AUTH_TIMEOUT',
      'Native auth timeout must be positive.'
    );
  }
  const deadline = createAuthDeadline(timeoutMs);
  const signInEndpoint =
    `${APPROVED_API_ORIGIN}/api/auth/sign-in/social`;
  try {
    const signInResponse = await authFetch(
      fetchImpl,
      signInEndpoint,
      {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'expo-origin': NATIVE_EXPO_ORIGIN,
          'x-skip-oauth-proxy': 'true',
        },
        body: JSON.stringify({
          provider: 'google',
          callbackURL: NATIVE_CALLBACK_URL,
        }),
      },
      deadline,
      'sign-in POST'
    );
    const signInText = await authResponseText(
      signInResponse,
      deadline,
      'sign-in POST'
    );
    if (signInResponse.status !== 200) {
      throw httpError('sign-in POST', signInResponse, signInText);
    }
    const contentType = signInResponse.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase();
    if (contentType !== 'application/json') {
      throw releaseError(
        'IOS_RELEASE_AUTH_CONTENT_TYPE',
        `Native auth sign-in POST returned ${contentType ?? 'no content type'}; expected application/json.`
      );
    }
    let raw;
    try {
      raw = JSON.parse(signInText);
    } catch (cause) {
      throw releaseError(
        'IOS_RELEASE_AUTH_MALFORMED_JSON',
        'Native auth sign-in POST returned malformed JSON.',
        cause
      );
    }
    const authorizationUrl = parseAuthorizationUrl(raw, {
      expectedClientIdSha256,
    });
    const authorizationState =
      new URL(authorizationUrl).searchParams.get('state');
    const initialStateCookie = authStateCookies(signInResponse.headers);
    validateSignedStateCookie(
      initialStateCookie,
      authorizationState,
      'IOS_RELEASE_AUTH_COOKIE',
      'sign-in POST'
    );
    const oauthState =
      initialStateCookie.kind === 'oauth_state'
        ? initialStateCookie.value
        : undefined;
    const proxyQuery = new URLSearchParams({
      authorizationURL: authorizationUrl,
    });
    if (oauthState !== undefined) proxyQuery.set('oauthState', oauthState);
    const proxyEndpoint =
      `${APPROVED_API_ORIGIN}/api/auth/expo-authorization-proxy?${proxyQuery}`;
    const proxyResponse = await authFetch(
      fetchImpl,
      proxyEndpoint,
      {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'text/html,application/xhtml+xml' },
      },
      deadline,
      'authorization proxy GET'
    );
    const proxyText = await authResponseText(
      proxyResponse,
      deadline,
      'authorization proxy GET'
    );
    if (![302, 303].includes(proxyResponse.status)) {
      throw httpError('authorization proxy GET', proxyResponse, proxyText);
    }
    const proxyLocation = proxyResponse.headers.get('location');
    if (proxyLocation !== authorizationUrl) {
      throw releaseError(
        'IOS_RELEASE_AUTH_PROXY',
        'Native auth proxy Location does not exactly match the validated Google authorization URL.'
      );
    }
    const proxyStateCookie = authStateCookies(proxyResponse.headers);
    const expectedProxyCookieKind =
      oauthState === undefined ? 'state' : 'oauth_state';
    if (
      proxyStateCookie.name !== initialStateCookie.name ||
      proxyStateCookie.kind !== expectedProxyCookieKind ||
      proxyStateCookie.value !== initialStateCookie.value
    ) {
      throw releaseError(
        'IOS_RELEASE_AUTH_PROXY',
        'Native auth proxy did not set the state cookie expected by the Expo client flow.'
      );
    }
    validateSignedStateCookie(
      proxyStateCookie,
      authorizationState,
      'IOS_RELEASE_AUTH_PROXY',
      'proxy'
    );
    return {
      endpoint: signInResponse.url || signInEndpoint,
      authorizationUrl,
      proxy: {
        endpoint: `${APPROVED_API_ORIGIN}/api/auth/expo-authorization-proxy`,
        status: proxyResponse.status,
        location: proxyLocation,
        stateCookieName: proxyStateCookie.name,
        oauthStateForwarded: oauthState !== undefined,
      },
    };
  } finally {
    deadline.clear();
  }
}
