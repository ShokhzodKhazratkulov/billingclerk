import type { GmailComposeDraft } from "@/components/email/email-compose-dialog";
import type { GmailConnectionSummary } from "@/lib/gmail/types";

export interface ComposeSession {
  id: number;
  connectionId: string;
  accountEmail: string;
  signatureEnabled: boolean;
  sendConfirmationMode: GmailConnectionSummary["sendConfirmationMode"];
  draft: GmailComposeDraft;
}
