import "server-only";

import { after } from "next/server";
import {
  sendExpoPushMessages,
  type ExpoPushMessage,
} from "@/lib/mobile/expo-push";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

interface OperationsNotification {
  orgId: string;
  actorUserId: string;
  actorDriverId: string | null;
  targetDriverId: string;
  conversationId: string;
  body: string;
}

const RECEIPT_AVAILABLE_DELAY_MS = 15 * 60_000;
const FOREGROUND_PUSH_BUDGET_MS = 3_000;

async function sendToAuthorizedDevices(
  orgId: string,
  messages: readonly ExpoPushMessage[]
): Promise<void> {
  const result = await sendExpoPushMessages(messages, {
    deadlineAt: Date.now() + FOREGROUND_PUSH_BUDGET_MS,
    maxAttempts: 1,
    timeoutMs: FOREGROUND_PUSH_BUDGET_MS,
  });
  if (result.invalidTokens.length > 0 || result.receipts.length > 0) {
    const availableAt = new Date(Date.now() + RECEIPT_AVAILABLE_DELAY_MS);
    await withOrg(orgId, async (tx) => {
      if (result.invalidTokens.length > 0) {
        await tx.mobileDevice.updateMany({
          where: {
            orgId,
            status: "Active",
            expoPushToken: { in: result.invalidTokens },
          },
          data: {
            expoPushToken: null,
            status: "Disabled",
          },
        });
      }
      if (result.receipts.length > 0) {
        await tx.mobilePushReceipt.createMany({
          data: result.receipts.map((receipt) => ({
            orgId,
            receiptId: receipt.id,
            expoPushToken: receipt.expoPushToken,
            availableAt,
          })),
          skipDuplicates: true,
        });
      }
    });
  }
  if (result.failures.length > 0) {
    const codes = [...new Set(result.failures.map((failure) => failure.code))];
    throw new Error(`Expo rejected push ticket(s): ${codes.join(", ")}`);
  }
}

export async function deliverOperationsMessageNotification(
  input: OperationsNotification
): Promise<void> {
  try {
    const devices = await withOrg(input.orgId, (tx) =>
      tx.mobileDevice.findMany({
        where: {
          orgId: input.orgId,
          status: "Active",
          // prisma-not-ok: nullable, but only installations with a token can receive push.
          expoPushToken: { not: null },
          // prisma-not-ok: userId is non-nullable; this excludes only the sender.
          userId: { not: input.actorUserId },
          user: {
            memberships: {
              some: {
                orgId: input.orgId,
                status: "active",
                role: {
                  in: input.actorDriverId
                    ? ["owner", "admin", "dispatcher"]
                    : ["driver"],
                },
                // OFFICE → DRIVER: the MEMBERSHIP must also be the target
                // driver's. `MobileDevice.driverId` below is a DENORMALIZED
                // copy with no FK, refreshed only when the app re-registers, so
                // when a driver profile is moved from one user to another the
                // ex-driver's phone keeps pointing at it and matches the device
                // filter alone — the message body then reaches someone who is
                // no longer that driver. `UserOrganization.driverId` is the
                // authoritative tenant-scoped mapping (it is what
                // `requireMobileContext` authorizes on), so requiring BOTH lets
                // the stale copy only ever narrow the audience, never widen it.
                // The driver → office branch is untouched: it targets a ROLE,
                // not a driver, and correctly matches office memberships that
                // carry no driverId at all.
                ...(input.actorDriverId
                  ? {}
                  : { driverId: input.targetDriverId }),
              },
            },
          },
          ...(input.actorDriverId
            ? { driverId: null }
            : { driverId: input.targetDriverId }),
        },
        select: { expoPushToken: true },
        take: 100,
      })
    );
    const tokens = devices
      .map((device) => device.expoPushToken)
      .filter((token): token is string => token !== null);
    if (tokens.length === 0) return;

    await sendToAuthorizedDevices(
      input.orgId,
      tokens.map((to) => ({
        to,
        sound: "default",
        title: input.actorDriverId ? "Driver message" : "Dispatch message",
        body: input.body,
        data: {
          route: "inbox",
          conversationId: input.conversationId,
        },
      }))
    );
  } catch (error) {
    captureError(error, {
      scope: "mobile.operations.notification",
      extra: {
        orgId: input.orgId,
        conversationId: input.conversationId,
      },
    });
  }
}

/** Keep notification transport out of the message mutation's response path.
 * Next/Vercel keeps the callback alive after the response; direct test/tool
 * callers fall back to a floating best-effort task. */
export function scheduleOperationsMessageNotification(
  input: OperationsNotification
): void {
  const run = () => deliverOperationsMessageNotification(input);
  try {
    after(run);
  } catch {
    void run();
  }
}

export async function deliverDriverAssignmentNotification(input: {
  orgId: string;
  driverId: string;
  loadId: string;
  loadNumber: string | null;
  origin: string;
  destination: string;
}): Promise<void> {
  try {
    const devices = await withOrg(input.orgId, (tx) =>
      tx.mobileDevice.findMany({
        where: {
          orgId: input.orgId,
          driverId: input.driverId,
          status: "Active",
          // prisma-not-ok: nullable, but only installations with a token can receive push.
          expoPushToken: { not: null },
          user: {
            memberships: {
              some: {
                orgId: input.orgId,
                status: "active",
                role: "driver",
              },
            },
          },
        },
        select: { expoPushToken: true },
        take: 20,
      })
    );
    const tokens = devices
      .map((device) => device.expoPushToken)
      .filter((token): token is string => token !== null);
    if (tokens.length === 0) return;
    await sendToAuthorizedDevices(
      input.orgId,
      tokens.map((to) => ({
        to,
        sound: "default",
        title: "New load assigned",
        body: `${input.loadNumber ?? "Load"} · ${input.origin} → ${input.destination}`,
        data: { route: "load", loadId: input.loadId },
      }))
    );
  } catch (error) {
    captureError(error, {
      scope: "mobile.assignment.notification",
      extra: { orgId: input.orgId, loadId: input.loadId },
    });
  }
}

export interface TripPlanNotification {
  orgId: string;
  driverId: string;
  tripId: string;
  tripNumber: string;
  version: number;
  kind: "released" | "amended" | "cancelled";
  loadCount: number;
}

/** One logical Trip notification per command, never one push per child load. */
export async function deliverTripPlanNotification(
  input: TripPlanNotification
): Promise<void> {
  try {
    const devices = await withOrg(input.orgId, (tx) =>
      tx.mobileDevice.findMany({
        where: {
          orgId: input.orgId,
          driverId: input.driverId,
          status: "Active",
          // prisma-not-ok: nullable, but only installations with a token can receive push.
          expoPushToken: { not: null },
          user: {
            memberships: {
              some: { orgId: input.orgId, status: "active", role: "driver" },
            },
          },
        },
        select: { expoPushToken: true },
        take: 20,
      })
    );
    const tokens = devices
      .map(({ expoPushToken }) => expoPushToken)
      .filter((token): token is string => token !== null);
    if (tokens.length === 0) return;
    const title = input.kind === "released"
      ? "Trip released"
      : input.kind === "amended"
        ? "Trip plan updated"
        : "Trip cancelled";
    const body = input.kind === "released"
      ? `${input.tripNumber} · ${input.loadCount} load${input.loadCount === 1 ? "" : "s"}`
      : `${input.tripNumber} · plan version ${input.version}`;
    await sendToAuthorizedDevices(
      input.orgId,
      tokens.map((to) => ({
        to,
        sound: "default",
        title,
        body,
        data: {
          route: "trip",
          tripId: input.tripId,
          version: String(input.version),
          kind: input.kind,
        },
      }))
    );
  } catch (error) {
    captureError(error, {
      scope: "mobile.trip.notification",
      extra: { orgId: input.orgId, tripId: input.tripId, kind: input.kind },
    });
  }
}

export function scheduleTripPlanNotification(input: TripPlanNotification): void {
  const run = () => deliverTripPlanNotification(input);
  try {
    after(run);
  } catch {
    void run();
  }
}
