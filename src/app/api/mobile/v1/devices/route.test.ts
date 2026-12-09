import { beforeEach, describe, expect, it, vi } from "vitest";

const requireMobileContext = vi.fn();
const registerMobileDevice = vi.fn();
const revokeMobileDevice = vi.fn();
const withOrg = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/mobile/context", () => ({
  requireMobileContext: (...args: unknown[]) => requireMobileContext(...args),
}));
vi.mock("@/lib/mobile/mobile-device", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mobile/mobile-device")>();
  return {
    ...actual,
    registerMobileDevice: (...args: unknown[]) => registerMobileDevice(...args),
    revokeMobileDevice: (...args: unknown[]) => revokeMobileDevice(...args),
  };
});
vi.mock("@/lib/with-org", () => ({
  withOrg: (...args: unknown[]) => withOrg(...args),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...args: unknown[]) => captureError(...args),
}));

import { NextRequest } from "next/server";
import { MobileDeviceRegistrationConflict } from "@/lib/mobile/mobile-device";
import { DELETE, PUT } from "./route";

const actor = {
  userId: "user-1",
  email: "driver@example.com",
  orgId: "org-1",
  role: "driver",
  driverId: "driver-1",
};

function request(method: "DELETE" | "PUT", body: unknown) {
  return new NextRequest("https://example.com/api/mobile/v1/devices", {
    method,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "BillingClerk/1.0",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireMobileContext.mockResolvedValue(actor);
  withOrg.mockImplementation((_orgId, callback) => callback({ tx: true }));
});

describe("/api/mobile/v1/devices", () => {
  it.each([
    ["ios", "ExpoPushToken[token-1]"],
    ["android", "ExpoPushToken[token-1]"],
    ["android", null],
  ])("maps %s registration with token %s through the authenticated tenant transaction", async (platform, expoPushToken) => {
    registerMobileDevice.mockResolvedValue({
      id: "device-1",
      installationId: "install-123",
      status: "Active",
      lastSeenAt: new Date("2026-08-12T12:00:00Z"),
    });
    const body = {
      installationId: "install-123",
      expoPushToken,
      appVersion: "1.0.0",
      platform,
    };

    const response = await PUT(request("PUT", body));

    expect(response.status).toBe(200);
    expect(withOrg).toHaveBeenCalledWith("org-1", expect.any(Function));
    expect(registerMobileDevice).toHaveBeenCalledWith(
      actor,
      body,
      expect.objectContaining({ userAgent: "BillingClerk/1.0" }),
      { tx: true }
    );
  });

  it("rejects unsupported platforms before touching an installation", async () => {
    const response = await PUT(request("PUT", {
      installationId: "install-123",
      expoPushToken: null,
      appVersion: "1.0.0",
      platform: "web",
    }));
    expect(response.status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
    expect(registerMobileDevice).not.toHaveBeenCalled();
  });

  it("rejects malformed revocation before opening a tenant transaction", async () => {
    const response = await DELETE(
      request("DELETE", { installationId: "short", orgId: "org-2" })
    );

    expect(response.status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
    expect(revokeMobileDevice).not.toHaveBeenCalled();
  });

  it("maps revocation only from the authenticated actor and installation", async () => {
    revokeMobileDevice.mockResolvedValue({ revoked: true });

    const response = await DELETE(
      request("DELETE", { installationId: "install-123" })
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, revoked: true });
    expect(revokeMobileDevice).toHaveBeenCalledWith(
      actor,
      { installationId: "install-123" },
      expect.objectContaining({ userAgent: "BillingClerk/1.0" }),
      { tx: true }
    );
  });

  it("preserves the registration sequence and platform on both ordered write methods", async () => {
    registerMobileDevice.mockResolvedValue({ id: "device-1" });
    revokeMobileDevice.mockResolvedValue({ revoked: true });
    const registration = {
      installationId: "install-123", expoPushToken: null, appVersion: "1.0.0",
      platform: "android", registrationSequence: 10,
    };
    expect((await PUT(request("PUT", registration))).status).toBe(200);
    expect(registerMobileDevice.mock.calls[0][1]).toEqual(registration);
    const revocation = { installationId: "install-123", platform: "android", registrationSequence: 11 };
    expect((await DELETE(request("DELETE", revocation))).status).toBe(200);
    expect(revokeMobileDevice.mock.calls[0][1]).toEqual(revocation);
  });

  it.each([0, -1, 1.5, 2_147_483_648, "1", null])("rejects invalid registration sequence %s before any transaction", async (registrationSequence) => {
    const common = { installationId: "install-123", platform: "android", registrationSequence };
    expect((await PUT(request("PUT", { ...common, expoPushToken: null, appVersion: "1.0.0" }))).status).toBe(400);
    expect((await DELETE(request("DELETE", common))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it("requires an explicit mobile platform for a sequenced revoke tombstone", async () => {
    expect((await DELETE(request("DELETE", { installationId: "install-123", registrationSequence: 1 }))).status).toBe(400);
    expect(withOrg).not.toHaveBeenCalled();
  });

  it.each(["PUT", "DELETE"] as const)("maps stale %s to a safe conflict without reporting a server error", async (method) => {
    const error = new MobileDeviceRegistrationConflict();
    registerMobileDevice.mockRejectedValue(error);
    revokeMobileDevice.mockRejectedValue(error);
    const common = { installationId: "install-123", platform: "android", registrationSequence: 1 };
    const response = method === "PUT"
      ? await PUT(request("PUT", { ...common, expoPushToken: "ExpoPushToken[private]", appVersion: "1.0.0" }))
      : await DELETE(request("DELETE", common));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "This device registration was superseded by a newer request.",
      code: "MOBILE_DEVICE_REGISTRATION_STALE",
    });
    expect(captureError).not.toHaveBeenCalled();
  });
});
