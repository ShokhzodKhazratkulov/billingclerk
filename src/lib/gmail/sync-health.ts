import "server-only";
import { withOrg } from "@/lib/with-org";
import {
  GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
  GMAIL_CONNECTION_STATUSES,
} from "@/lib/gmail/types";

/** Update only classification-owned health without hiding watch/token errors. */
export async function updateGmailSyncHealth(
  orgId: string,
  connectionId: string,
  failed: number
): Promise<void> {
  await withOrg(orgId, async (tx) => {
    const activeConnection = {
      id: connectionId,
      orgId,
      status: GMAIL_CONNECTION_STATUSES.ACTIVE,
    };
    await tx.gmailConnection.updateMany({
      where: activeConnection,
      data: { lastSyncAt: new Date() },
    });

    if (failed > 0) {
      await tx.gmailConnection.updateMany({
        where: {
          ...activeConnection,
          OR: [
            { lastErrorCode: null },
            { lastErrorCode: GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE },
          ],
        },
        data: {
          lastErrorCode: GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
          lastErrorAt: new Date(),
        },
      });
      return;
    }

    await tx.gmailConnection.updateMany({
      where: {
        ...activeConnection,
        lastErrorCode: GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
      },
      data: {
        lastErrorCode: null,
        lastErrorAt: null,
      },
    });
  });
}
