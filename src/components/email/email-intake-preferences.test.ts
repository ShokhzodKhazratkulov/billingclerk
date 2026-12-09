import { describe, expect, it } from "vitest";
import {
  gmailIntakeLabelOptions,
  gmailSettingsLabelConnectionId,
} from "@/components/email/email-mailbox-preferences";

describe("Gmail intake preference privacy", () => {
  it("does not load mailbox label metadata for a manager without view access", () => {
    expect(
      gmailSettingsLabelConnectionId({
        id: "private-connection",
        canView: false,
        canManage: true,
      })
    ).toBeNull();
    expect(
      gmailSettingsLabelConnectionId({
        id: "visible-connection",
        canView: true,
        canManage: true,
      })
    ).toBe("visible-connection");
  });

  it("always offers built-in categories without a Gmail metadata read", () => {
    expect(gmailIntakeLabelOptions([], [])).toEqual([
      { id: "CATEGORY_FORUMS", name: "Forums" },
      { id: "CATEGORY_PROMOTIONS", name: "Promotions" },
      { id: "CATEGORY_SOCIAL", name: "Social" },
      { id: "CATEGORY_UPDATES", name: "Updates" },
    ]);
  });

  it("keeps saved private rules editable without exposing label IDs or counts", () => {
    const options = gmailIntakeLabelOptions([], [
      "Label_private_a",
      "Label_private_b",
    ]);
    expect(options).toEqual(
      expect.arrayContaining([
        { id: "Label_private_a", name: "Saved private label 1" },
        { id: "Label_private_b", name: "Saved private label 2" },
      ])
    );
    expect(options.map((option) => option.name).join(" ")).not.toContain(
      "Label_private"
    );
    expect(options.every((option) => !("messagesTotal" in option))).toBe(true);
    expect(options.every((option) => !("messagesUnread" in option))).toBe(true);
  });
});
