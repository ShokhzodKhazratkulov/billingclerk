import { logAction, systemActor } from "@/lib/audit";
import { assignLoadDriver } from "@/lib/loads/assign-driver";
import { captureError } from "@/lib/observe";
import {
  invoiceEmailEnabled,
  setInvoiceEmail,
  setStatementEmail,
  statementEmailEnabled,
} from "@/lib/delivery-prefs";
import { isDigestEnabled, setDigestEnabled } from "@/lib/telegram/settings";
import { withOrg } from "@/lib/with-org";

type BotPreferenceKey = "digest" | "invoiceEmail" | "statementEmail";

export async function setAuditedBotPreference(args: {
  orgId: string;
  telegramUserId?: number;
  key: BotPreferenceKey;
  enabled: boolean;
}): Promise<void> {
  await withOrg(args.orgId, async (tx) => {
    const read = () => {
      switch (args.key) {
        case "digest":
          return isDigestEnabled(args.orgId, tx);
        case "invoiceEmail":
          return invoiceEmailEnabled(args.orgId, tx);
        case "statementEmail":
          return statementEmailEnabled(args.orgId, tx);
      }
    };
    const before = await read();
    switch (args.key) {
      case "digest":
        await setDigestEnabled(args.orgId, args.enabled, tx);
        break;
      case "invoiceEmail":
        await setInvoiceEmail(args.orgId, args.enabled, tx);
        break;
      case "statementEmail":
        await setStatementEmail(args.orgId, args.enabled, tx);
        break;
    }
    const after = await read();
    await logAction(
      systemActor(args.orgId, "telegram", args.telegramUserId),
      {
        action: "settings.deliveryPreference.update",
        entityType: "AppConfig",
        entityId: args.key,
        changes: {
          before: { [args.key]: before },
          after: { [args.key]: after },
        },
        route: `telegram settings:${args.key}`,
      },
      tx
    );
  });
}

/** Resolve through the governed assignment service; never write Load directly. */
export async function assignDriver(
  ctx: { reply: (text: string) => Promise<unknown> },
  orgId: string,
  loadRef: string,
  driverName: string,
  telegramUserId?: number
): Promise<void> {
  try {
    const result = await assignLoadDriver({
      actor: systemActor(orgId, "telegram", telegramUserId),
      loadRef,
      driverName,
      route: "telegram /assign",
    });
    await ctx.reply(result.message);
  } catch (error) {
    captureError(error, { scope: "telegram.assignDriver" });
    await ctx.reply("❌ Assignment failed before it could be safely recorded. Try again.");
  }
}
