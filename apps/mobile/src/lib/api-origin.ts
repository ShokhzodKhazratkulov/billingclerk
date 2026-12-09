export const APPROVED_RELEASE_API_ORIGIN =
  'https://www.haulspan.app';
export const DEVELOPMENT_API_ORIGIN = 'http://127.0.0.1:3000';

type ResolveApiOriginOptions = {
  isDevelopment: boolean;
  developmentOverride?: string;
  releaseApiOrigin: unknown;
};

function validateOrigin(
  value: unknown,
  missingMessage: string,
  invalidMessage: string
): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(missingMessage);
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new Error(invalidMessage, {
      cause,
    });
  }

  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.origin !== value ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    throw new Error(invalidMessage);
  }
  return value;
}

export function resolveApiOrigin({
  isDevelopment,
  developmentOverride,
  releaseApiOrigin,
}: ResolveApiOriginOptions): string {
  if (isDevelopment) {
    return validateOrigin(
      developmentOverride ?? DEVELOPMENT_API_ORIGIN,
      'Development API origin is missing.',
      'Development API origin must be an absolute HTTP(S) origin.'
    );
  }

  const configuredOrigin = validateOrigin(
    releaseApiOrigin,
    'Release API origin is missing from the signed Expo config.',
    'Release API origin must be an absolute HTTP(S) origin.'
  );
  if (
    !configuredOrigin.startsWith('https://') ||
    configuredOrigin !== APPROVED_RELEASE_API_ORIGIN
  ) {
    throw new Error(
      'Release API origin does not match the approved production origin.'
    );
  }
  return configuredOrigin;
}
