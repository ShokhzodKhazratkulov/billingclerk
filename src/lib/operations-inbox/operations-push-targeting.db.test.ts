import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sendExpoPushMessages = vi.hoisted(() =>
  vi.fn(async (messages: ReadonlyArray<{ to: string }>) => {
    void messages;
    return { invalidTokens: [], receipts: [], failures: [] };
  })
);
vi.mock("@/lib/mobile/expo-push", () => ({ sendExpoPushMessages }));

import prisma from "@/lib/db";
import { deliverOperationsMessageNotification } from "@/lib/mobile/operations-notifications";

/**
 * WHO GETS THE PUSH when the office writes to a driver — against real
 * PostgreSQL, because the whole defect is a JOIN.
 *
 * THE REPRODUCTION: a Driver profile is reassigned from one person to another
 * (a driver leaves, their profile is handed to their replacement). The
 * authoritative mapping is `UserOrganization.driverId`, which moves. But
 * `MobileDevice.driverId` is a DENORMALIZED copy with no foreign key, written
 * when the app registers and refreshed only when it registers again — so the
 * EX-driver's phone still claims to be that driver. Filtering devices on that
 * stale copy alone returns both phones, and the message body reaches someone
 * who is no longer that driver.
 *
 * The fix requires the MEMBERSHIP to carry the target driverId too, so the
 * device's stale copy can only ever narrow the audience, never widen it.
 *
 * `sendExpoPushMessages` is mocked because the assertion is about WHICH TOKENS
 * are selected; every row the selection reads is real.
 */
const DB_URL = process.env.DATABASE_URL;
const RUN = `opspush${process.pid}${Date.now()}${randomUUID().slice(0, 8)}`.replace(
  /-/g,
  ""
);

const ORG = `${RUN}org`;
const DRIVER = `${RUN}driver`;
const USER_OLD = `${RUN}userold`;
const USER_NEW = `${RUN}usernew`;
const OFFICE_USER = `${RUN}useroffice`;
const TOKEN_OLD = "ExponentPushToken[stale-ex-driver-phone]";
const TOKEN_NEW = "ExponentPushToken[current-driver-phone]";

describe.skipIf(!DB_URL)("office → driver push targeting", () => {
  beforeAll(async () => {
    await prisma.organization.create({ data: { id: ORG, name: `Push ${RUN}` } });
    await prisma.user.createMany({
      data: [
        { id: USER_OLD, email: `${RUN}-old@example.test`, name: "Former Driver" },
        { id: USER_NEW, email: `${RUN}-new@example.test`, name: "Current Driver" },
        { id: OFFICE_USER, email: `${RUN}-office@example.test`, name: "Dispatch" },
      ],
    });
    await prisma.driver.create({
      data: { id: DRIVER, orgId: ORG, name: "Driver profile" },
    });
    await prisma.userOrganization.createMany({
      data: [
        // The profile has MOVED: only the new user's membership carries it.
        {
          id: `${RUN}memold`,
          userId: USER_OLD,
          orgId: ORG,
          role: "driver",
          status: "active",
          driverId: null,
        },
        {
          id: `${RUN}memnew`,
          userId: USER_NEW,
          orgId: ORG,
          role: "driver",
          status: "active",
          driverId: DRIVER,
        },
        {
          id: `${RUN}memoffice`,
          userId: OFFICE_USER,
          orgId: ORG,
          role: "dispatcher",
          status: "active",
        },
      ],
    });
    // BOTH phones still claim the driver profile — the ex-driver's copy is
    // stale because nothing refreshes it until that app re-registers.
    await prisma.mobileDevice.createMany({
      data: [
        {
          id: `${RUN}devold`,
          orgId: ORG,
          userId: USER_OLD,
          driverId: DRIVER,
          installationId: `${RUN}-install-old`,
          expoPushToken: TOKEN_OLD,
          platform: "ios",
          status: "Active",
        },
        {
          id: `${RUN}devnew`,
          orgId: ORG,
          userId: USER_NEW,
          driverId: DRIVER,
          installationId: `${RUN}-install-new`,
          expoPushToken: TOKEN_NEW,
          platform: "ios",
          status: "Active",
        },
      ],
    });
  });

  afterAll(async () => {
    if (!DB_URL) return;
    await prisma.mobileDevice.deleteMany({ where: { orgId: ORG } });
    await prisma.userOrganization.deleteMany({ where: { orgId: ORG } });
    await prisma.driver.deleteMany({ where: { orgId: ORG } });
    await prisma.user.deleteMany({
      where: { id: { in: [USER_OLD, USER_NEW, OFFICE_USER] } },
    });
    await prisma.organization.deleteMany({ where: { id: ORG } });
  });

  it("sends ONLY to the phone whose MEMBERSHIP carries the target driver", async () => {
    sendExpoPushMessages.mockClear();

    await deliverOperationsMessageNotification({
      orgId: ORG,
      actorUserId: OFFICE_USER,
      // Office-authored: this null selects the office → driver branch.
      actorDriverId: null,
      targetDriverId: DRIVER,
      conversationId: `${RUN}conv`,
      body: "Operational detail the ex-driver must not read.",
    });

    expect(sendExpoPushMessages).toHaveBeenCalledTimes(1);
    const sent = sendExpoPushMessages.mock.calls[0]?.[0] ?? [];
    const tokens = sent.map((m) => m.to);
    expect(tokens).toEqual([TOKEN_NEW]);
    expect(tokens).not.toContain(TOKEN_OLD);
  });

  it("sends NOTHING when no membership carries the target driver any more", async () => {
    sendExpoPushMessages.mockClear();
    await prisma.userOrganization.update({
      where: { id: `${RUN}memnew` },
      data: { driverId: null },
    });
    try {
      await deliverOperationsMessageNotification({
        orgId: ORG,
        actorUserId: OFFICE_USER,
        actorDriverId: null,
        targetDriverId: DRIVER,
        conversationId: `${RUN}conv`,
        body: "Nobody holds this profile.",
      });
      // Both devices still carry the stale driverId; neither may be selected.
      expect(sendExpoPushMessages).not.toHaveBeenCalled();
    } finally {
      await prisma.userOrganization.update({
        where: { id: `${RUN}memnew` },
        data: { driverId: DRIVER },
      });
    }
  });

  it("leaves the driver → office direction alone (it targets a ROLE)", async () => {
    sendExpoPushMessages.mockClear();

    await deliverOperationsMessageNotification({
      orgId: ORG,
      actorUserId: USER_NEW,
      // Driver-authored → the office branch, whose memberships carry NO
      // driverId at all. Narrowing it by driverId would silence every push.
      actorDriverId: DRIVER,
      targetDriverId: DRIVER,
      conversationId: `${RUN}conv`,
      body: "Driver to dispatch.",
    });

    // The office user has no registered device here, so nothing is sent — but
    // the query must not have thrown, and adding an office device would make it
    // deliver. The negative control that matters is the branch below.
    expect(sendExpoPushMessages).not.toHaveBeenCalled();

    await prisma.mobileDevice.create({
      data: {
        id: `${RUN}devoffice`,
        orgId: ORG,
        userId: OFFICE_USER,
        driverId: null,
        installationId: `${RUN}-install-office`,
        expoPushToken: "ExponentPushToken[dispatch-desk]",
        platform: "ios",
        status: "Active",
      },
    });
    await deliverOperationsMessageNotification({
      orgId: ORG,
      actorUserId: USER_NEW,
      actorDriverId: DRIVER,
      targetDriverId: DRIVER,
      conversationId: `${RUN}conv`,
      body: "Driver to dispatch, with a desk listening.",
    });
    expect(sendExpoPushMessages).toHaveBeenCalledTimes(1);
    expect(
      (sendExpoPushMessages.mock.calls[0]?.[0] ?? []).map((m) => m.to)
    ).toEqual(["ExponentPushToken[dispatch-desk]"]);
  });
});
