import { describe, expect, it } from "vitest";
import { isStatementDeliverableStatus, statementDeliveryChannels } from "./statement-delivery";

describe("statement delivery rules", () => {
  it.each(["Finalized", "Paid"])("allows %s statements", (status) => {
    expect(isStatementDeliverableStatus(status)).toBe(true);
  });

  it.each(["Draft", "Voided"])("blocks %s statements", (status) => {
    expect(isStatementDeliverableStatus(status)).toBe(false);
  });

  it("falls back to email-only without a Telegram link", () => {
    expect(statementDeliveryChannels(false)).toEqual(["email"]);
    expect(statementDeliveryChannels(true)).toEqual(["email", "telegram"]);
  });
});
