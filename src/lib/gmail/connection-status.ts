import "server-only";
import { withOrg } from "@/lib/with-org";

/**
 * A retained official Gmail row is a sticky legacy-retirement marker.
 *
 * Reauth/setup failures and an explicit disconnect must never silently restart
 * the hidden global app-password collector. Revoked rows are intentionally
 * retained for this consent boundary as well as audit history.
 */
export async function hasOfficialGmailTakeover(
  orgId: string
): Promise<boolean> {
  const connection = await withOrg(orgId, (tx) =>
    tx.gmailConnection.findFirst({
      where: { orgId },
      select: { id: true },
    })
  );
  return connection !== null;
}
