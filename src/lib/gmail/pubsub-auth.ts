/**
 * Offline verification for authenticated Google Cloud Pub/Sub push requests.
 *
 * Pub/Sub supplies a Google-signed OIDC token in the Authorization header. jose
 * caches Google's rotating JWKS while enforcing the signature, algorithm,
 * issuer, audience, expiry, and token age. We additionally pin the exact push
 * service-account email and require Google's verified-email claim.
 */
import "server-only";
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
} from "jose";

const GOOGLE_OIDC_JWKS_URL = new URL(
  "https://www.googleapis.com/oauth2/v3/certs"
);
const GOOGLE_OIDC_ISSUERS = [
  "accounts.google.com",
  "https://accounts.google.com",
] as const;
const MAX_BEARER_TOKEN_LENGTH = 16_384;
const COMPACT_JWT_PATTERN =
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const googleJwks = createRemoteJWKSet(GOOGLE_OIDC_JWKS_URL, {
  timeoutDuration: 5_000,
});

interface GooglePubSubClaims extends JWTPayload {
  email?: unknown;
  email_verified?: unknown;
}

export interface GmailPubSubIdentity {
  email: string;
  subject: string;
}

export class GmailPubSubAuthError extends Error {
  constructor() {
    super("Invalid Gmail Pub/Sub authorization");
    this.name = "GmailPubSubAuthError";
  }
}

function expectedAudience(): string {
  const appUrl = process.env.APP_URL?.replace(/\/+$/, "");
  if (!appUrl) throw new GmailPubSubAuthError();
  return `${appUrl}/api/gmail/push`;
}

function expectedServiceAccountEmail(): string {
  const email = process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL;
  if (!email) throw new GmailPubSubAuthError();
  return email;
}

function bearerToken(authorization: string | null): string {
  if (!authorization || authorization.length > MAX_BEARER_TOKEN_LENGTH + 8) {
    throw new GmailPubSubAuthError();
  }
  const match = /^Bearer ([^\s]+)$/i.exec(authorization);
  const token = match?.[1];
  if (
    !token ||
    token.length > MAX_BEARER_TOKEN_LENGTH ||
    !COMPACT_JWT_PATTERN.test(token)
  ) {
    throw new GmailPubSubAuthError();
  }
  return token;
}

export async function verifyGmailPubSubAuthorization(
  authorization: string | null
): Promise<GmailPubSubIdentity> {
  const token = bearerToken(authorization);
  const audience = expectedAudience();
  const serviceAccountEmail = expectedServiceAccountEmail();

  try {
    const { payload } = await jwtVerify<GooglePubSubClaims>(
      token,
      googleJwks,
      {
        algorithms: ["RS256"],
        issuer: [...GOOGLE_OIDC_ISSUERS],
        audience,
        requiredClaims: ["exp", "iat", "sub", "email", "email_verified"],
        // Google documents that Pub/Sub may reuse a push token for up to an hour.
        maxTokenAge: "65 minutes",
        clockTolerance: 5,
      }
    );

    if (
      !GOOGLE_OIDC_ISSUERS.some((issuer) => issuer === payload.iss) ||
      payload.aud !== audience ||
      payload.email !== serviceAccountEmail ||
      payload.email_verified !== true ||
      typeof payload.sub !== "string" ||
      !payload.sub
    ) {
      throw new GmailPubSubAuthError();
    }

    return { email: serviceAccountEmail, subject: payload.sub };
  } catch {
    throw new GmailPubSubAuthError();
  }
}
