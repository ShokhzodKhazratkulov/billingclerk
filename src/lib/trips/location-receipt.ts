import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import {
  MAX_TRIP_LOCATION_RECEIPT_LENGTH,
  MAX_TRIP_MAPBOX_ID_LENGTH,
  TRIP_LOCATION_FACT_MAX,
  type TripLocationFacts,
} from "./location-search-contract";

const FORMAT_VERSION = 1 as const;
const PURPOSE = "haulspan.trip-location" as const;
const MIN_SECRET_LENGTH = 16;
export const TRIP_LOCATION_RECEIPT_TTL_MS = 30 * 60 * 1_000;

const nullableBoundedText = (max: number) =>
  z.string().min(1).max(max).nullable();

const receiptPayloadSchema = z
  .object({
    v: z.literal(FORMAT_VERSION),
    purpose: z.literal(PURPOSE),
    orgId: z.string().min(1).max(TRIP_LOCATION_FACT_MAX.actorId),
    userId: z.string().min(1).max(TRIP_LOCATION_FACT_MAX.actorId),
    mapboxId: z.string().min(1).max(MAX_TRIP_MAPBOX_ID_LENGTH),
    storage: z.enum(["temporary", "permanent"]),
    exp: z.number().int().safe().positive(),
    location: z
      .object({
        name: z.string().min(1).max(TRIP_LOCATION_FACT_MAX.name),
        address: nullableBoundedText(TRIP_LOCATION_FACT_MAX.address),
        city: nullableBoundedText(TRIP_LOCATION_FACT_MAX.city),
        state: nullableBoundedText(TRIP_LOCATION_FACT_MAX.state),
        postalCode: nullableBoundedText(TRIP_LOCATION_FACT_MAX.postalCode),
        locationType: nullableBoundedText(TRIP_LOCATION_FACT_MAX.locationType),
        latitude: z.number().finite().min(-90).max(90),
        longitude: z.number().finite().min(-180).max(180),
      })
      .strict(),
  })
  .strict();

type ReceiptPayload = z.infer<typeof receiptPayloadSchema>;

export type TripLocationReceiptFailure =
  | "malformed"
  | "tampered"
  | "expired"
  | "scope_mismatch";

export type TripLocationReceiptVerification =
  | {
      ok: true;
      location: TripLocationFacts;
      mapboxId: string;
      storage: "temporary" | "permanent";
      expiresAt: number;
    }
  | { ok: false; reason: TripLocationReceiptFailure };

function signingSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      "Trip location receipt signing requires BETTER_AUTH_SECRET with at least 16 characters"
    );
  }
  return secret;
}

function signature(encoded: string): string {
  return createHmac("sha256", signingSecret())
    .update(`${PURPOSE}.v${FORMAT_VERSION}.`)
    .update(encoded)
    .digest("base64url");
}

function signaturesMatch(provided: string, expected: string): boolean {
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return providedBytes.length === expectedBytes.length &&
    timingSafeEqual(providedBytes, expectedBytes);
}

/**
 * Minted only from provider facts parsed by the server. The storage claim keeps
 * temporary Search Box facts usable for planning without making them durable.
 */
export function mintTripLocationReceipt(input: {
  orgId: string;
  userId: string;
  mapboxId: string;
  storage: "temporary" | "permanent";
  location: TripLocationFacts;
  now?: Date;
}): string {
  const now = input.now ?? new Date();
  const payload: ReceiptPayload = receiptPayloadSchema.parse({
    v: FORMAT_VERSION,
    purpose: PURPOSE,
    orgId: input.orgId,
    userId: input.userId,
    mapboxId: input.mapboxId,
    storage: input.storage,
    exp: now.getTime() + TRIP_LOCATION_RECEIPT_TTL_MS,
    location: input.location,
  });
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const token = `${encoded}.${signature(encoded)}`;
  if (token.length > MAX_TRIP_LOCATION_RECEIPT_LENGTH) {
    throw new Error("Trip location receipt exceeds its wire bound");
  }
  return token;
}

/**
 * Signature verification precedes JSON parsing. A valid receipt is also bound
 * to the exact signed-in organization and user and expires quickly.
 */
export function verifyTripLocationReceipt(
  token: string,
  expected: { orgId: string; userId: string },
  now = new Date()
): TripLocationReceiptVerification {
  if (token.length === 0 || token.length > MAX_TRIP_LOCATION_RECEIPT_LENGTH) {
    return { ok: false, reason: "malformed" };
  }
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: "malformed" };
  }
  const [encoded, providedSignature] = parts;
  if (!signaturesMatch(providedSignature, signature(encoded))) {
    return { ok: false, reason: "tampered" };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const parsed = receiptPayloadSchema.safeParse(decoded);
  if (!parsed.success) return { ok: false, reason: "malformed" };
  if (
    parsed.data.orgId !== expected.orgId ||
    parsed.data.userId !== expected.userId
  ) {
    return { ok: false, reason: "scope_mismatch" };
  }
  if (parsed.data.exp <= now.getTime()) {
    return { ok: false, reason: "expired" };
  }
  return {
    ok: true,
    location: parsed.data.location,
    mapboxId: parsed.data.mapboxId,
    storage: parsed.data.storage,
    expiresAt: parsed.data.exp,
  };
}
