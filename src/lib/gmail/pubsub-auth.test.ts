import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const jwks = vi.fn();
  return {
    jwks,
    createRemoteJWKSet: vi.fn((url: URL) => {
      void url;
      return jwks;
    }),
    jwtVerify: vi.fn(),
  };
});

vi.mock("jose", () => ({
  createRemoteJWKSet: mocks.createRemoteJWKSet,
  jwtVerify: mocks.jwtVerify,
}));

import {
  GmailPubSubAuthError,
  verifyGmailPubSubAuthorization,
} from "@/lib/gmail/pubsub-auth";

const TOKEN = "header.payload.signature";
const savedAppUrl = process.env.APP_URL;
const savedServiceAccount = process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL;

const validPayload = () => ({
  iss: "https://accounts.google.com",
  aud: "https://app.test/api/gmail/push",
  sub: "google-service-account-subject",
  email: "gmail-push@project.iam.gserviceaccount.com",
  email_verified: true,
  iat: Math.floor(Date.now() / 1000) - 30,
  exp: Math.floor(Date.now() / 1000) + 3_000,
});

beforeEach(() => {
  mocks.jwtVerify.mockReset();
  process.env.APP_URL = "https://app.test/";
  process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL =
    "gmail-push@project.iam.gserviceaccount.com";
  mocks.jwtVerify.mockResolvedValue({
    payload: validPayload(),
    protectedHeader: { alg: "RS256" },
  });
});

afterEach(() => {
  if (savedAppUrl === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = savedAppUrl;
  if (savedServiceAccount === undefined) {
    delete process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL;
  } else {
    process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL = savedServiceAccount;
  }
});

describe("Gmail Pub/Sub OIDC authentication", () => {
  it("verifies Google RS256 tokens against the rotating JWKS and exact claims", async () => {
    await expect(
      verifyGmailPubSubAuthorization(`Bearer ${TOKEN}`)
    ).resolves.toEqual({
      email: "gmail-push@project.iam.gserviceaccount.com",
      subject: "google-service-account-subject",
    });

    const jwksUrl = mocks.createRemoteJWKSet.mock.calls[0]?.[0] as URL;
    expect(jwksUrl.toString()).toBe(
      "https://www.googleapis.com/oauth2/v3/certs"
    );
    expect(mocks.jwtVerify).toHaveBeenCalledWith(
      TOKEN,
      mocks.jwks,
      expect.objectContaining({
        algorithms: ["RS256"],
        issuer: [
          "accounts.google.com",
          "https://accounts.google.com",
        ],
        audience: "https://app.test/api/gmail/push",
        requiredClaims: ["exp", "iat", "sub", "email", "email_verified"],
      })
    );
  });

  it.each([
    null,
    "",
    "Basic abc",
    "Bearer",
    "Bearer not-a-jwt",
    "Bearer header.payload.signature trailing",
  ])("rejects a malformed authorization header: %s", async (authorization) => {
    await expect(
      verifyGmailPubSubAuthorization(authorization)
    ).rejects.toBeInstanceOf(GmailPubSubAuthError);
  });

  it.each([
    { email: "other@project.iam.gserviceaccount.com" },
    { email_verified: false },
    { iss: "https://attacker.example" },
    { aud: ["https://app.test/api/gmail/push", "https://extra.example"] },
    { sub: "" },
  ])("rejects a signed token with non-exact identity claims", async (override) => {
    mocks.jwtVerify.mockResolvedValueOnce({
      payload: { ...validPayload(), ...override },
      protectedHeader: { alg: "RS256" },
    });

    await expect(
      verifyGmailPubSubAuthorization(`Bearer ${TOKEN}`)
    ).rejects.toBeInstanceOf(GmailPubSubAuthError);
  });

  it("fails closed when verification or required configuration is unavailable", async () => {
    mocks.jwtVerify.mockRejectedValueOnce(new Error("bad signature"));
    await expect(
      verifyGmailPubSubAuthorization(`Bearer ${TOKEN}`)
    ).rejects.toBeInstanceOf(GmailPubSubAuthError);

    delete process.env.GMAIL_PUBSUB_SERVICE_ACCOUNT_EMAIL;
    await expect(
      verifyGmailPubSubAuthorization(`Bearer ${TOKEN}`)
    ).rejects.toBeInstanceOf(GmailPubSubAuthError);
  });
});
