import { describe, expect, it } from 'vitest';

import {
  APPROVED_RELEASE_API_ORIGIN,
  DEVELOPMENT_API_ORIGIN,
  resolveApiOrigin,
} from './api-origin';

describe('resolveApiOrigin', () => {
  it('uses a development override only in development', () => {
    expect(
      resolveApiOrigin({
        isDevelopment: true,
        developmentOverride: 'https://dev-api.example.com',
        releaseApiOrigin: undefined,
      })
    ).toBe('https://dev-api.example.com');
    expect(
      resolveApiOrigin({
        isDevelopment: true,
        releaseApiOrigin: undefined,
      })
    ).toBe(DEVELOPMENT_API_ORIGIN);
  });

  it('uses only the approved value from signed release config', () => {
    expect(
      resolveApiOrigin({
        isDevelopment: false,
        developmentOverride: 'https://evil.example.com',
        releaseApiOrigin: APPROVED_RELEASE_API_ORIGIN,
      })
    ).toBe(APPROVED_RELEASE_API_ORIGIN);
  });

  it.each([
    ['missing', undefined],
    ['wrong type', 42],
    ['malformed', 'not a URL'],
    ['HTTP', 'http://www.haulspan.app'],
    ['wrong host', 'https://evil.example.com'],
    ['path-bearing', `${APPROVED_RELEASE_API_ORIGIN}/api`],
    ['credential-bearing', 'https://user@www.haulspan.app'],
  ])('fails closed on %s release config', (_label, releaseApiOrigin) => {
    expect(() =>
      resolveApiOrigin({
        isDevelopment: false,
        developmentOverride: APPROVED_RELEASE_API_ORIGIN,
        releaseApiOrigin,
      })
    ).toThrow();
  });

  it('rejects malformed development overrides', () => {
    expect(() =>
      resolveApiOrigin({
        isDevelopment: true,
        developmentOverride: 'dev-api.example.com',
        releaseApiOrigin: APPROVED_RELEASE_API_ORIGIN,
      })
    ).toThrow(/Development API origin/);
  });
});
