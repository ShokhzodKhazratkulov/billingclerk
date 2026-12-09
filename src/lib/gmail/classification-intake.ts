import "server-only";
import { withOrg } from "@/lib/with-org";

export class GmailClassificationIntakeExcluded extends Error {
  constructor() {
    super("Gmail message is excluded by the current intake policy");
    this.name = "GmailClassificationIntakeExcluded";
  }
}

export async function releaseExcludedClassification(
  orgId: string,
  id: string
): Promise<void> {
  const released = await withOrg(orgId, (tx) =>
    tx.gmailClassification.deleteMany({
      where: { id, orgId, status: "Processing" },
    })
  );
  if (released.count !== 1) {
    throw new Error("Gmail classification claim was lost before intake release");
  }
}
