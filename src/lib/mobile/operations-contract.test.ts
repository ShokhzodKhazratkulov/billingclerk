import { describe, expect, it } from "vitest";
import {
  driverAvailabilityInputSchema,
  locationShareCommandSchema,
  mobileDeviceInputSchema,
  mobileDeviceRevokeInputSchema,
  operationsExceptionCreateSchema,
  operationsMessageInputSchema,
} from "./operations-contract";

describe("mobile operations wire contracts", () => {
  it("requires a stable message mutation identity", () => {
    expect(
      operationsMessageInputSchema.safeParse({
        requestId: "msg:device:1234",
        driverId: "driver-1",
        body: "Gate release approved.",
      }).success
    ).toBe(true);
    expect(
      operationsMessageInputSchema.safeParse({
        driverId: "driver-1",
        body: "No identity",
      }).success
    ).toBe(false);
  });

  it("bounds availability to operational states", () => {
    expect(
      driverAvailabilityInputSchema.safeParse({
        status: "OffDuty",
        note: "Hours reset",
      }).success
    ).toBe(true);
    expect(
      driverAvailabilityInputSchema.safeParse({ status: "Inactive" }).success
    ).toBe(false);
  });

  it("requires explicit consent commands for location sharing", () => {
    expect(
      locationShareCommandSchema.safeParse({
        command: "checkin",
        loadId: "load-1",
        lat: 39.1,
        lng: -76.8,
      }).success
    ).toBe(true);
    expect(
      locationShareCommandSchema.safeParse({
        command: "checkin",
        loadId: "load-1",
        lat: 139.1,
        lng: -76.8,
      }).success
    ).toBe(false);
  });

  it("keeps exception severity and category structured", () => {
    expect(
      operationsExceptionCreateSchema.safeParse({
        requestId: "exception:device:123",
        loadId: "load-1",
        category: "Safety",
        severity: "Critical",
        summary: "Unsafe loading access.",
      }).success
    ).toBe(true);
  });

  it("does not accept a notification token without an installation identity", () => {
    expect(
      mobileDeviceInputSchema.safeParse({
        installationId: "install-123",
        expoPushToken: "ExponentPushToken[abc]",
        appVersion: "1.0.0",
        platform: "ios",
      }).success
    ).toBe(true);
    expect(
      mobileDeviceInputSchema.safeParse({
        expoPushToken: "ExponentPushToken[abc]",
        appVersion: "1.0.0",
        platform: "ios",
      }).success
    ).toBe(false);
  });

  it("accepts only an installation identity for device revocation", () => {
    expect(
      mobileDeviceRevokeInputSchema.safeParse({
        installationId: "install-123",
      }).success
    ).toBe(true);
    expect(
      mobileDeviceRevokeInputSchema.safeParse({
        installationId: "install-123",
        orgId: "org-2",
      }).success
    ).toBe(false);
  });
});
