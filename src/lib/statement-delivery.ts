export type StatementDeliveryChannel = "email" | "telegram";

export interface WeeklyStatementDelivery {
  id: string;
  driverId: string;
  status: string;
  telegramLinked: boolean;
  lastSent: { channel: StatementDeliveryChannel; sentAt: string } | null;
}

export function isStatementDeliverableStatus(status: string): boolean {
  return status === "Finalized" || status === "Paid";
}

export function statementDeliveryChannels(telegramLinked: boolean): StatementDeliveryChannel[] {
  return telegramLinked ? ["email", "telegram"] : ["email"];
}
