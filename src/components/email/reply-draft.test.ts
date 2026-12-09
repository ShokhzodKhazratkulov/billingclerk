import { describe, expect, it } from "vitest";
import {
  buildCcAwareReplyDraft,
  buildCustomerUpdateReplyDraft,
  buildForwardDraft,
  buildMessageActionDrafts,
  buildReplyAllDraft,
  buildReplyDraft,
} from "@/components/email/reply-draft";
import type { GmailMessageDetail } from "@/lib/gmail/types";

function message(
  overrides: Partial<GmailMessageDetail> = {}
): GmailMessageDetail {
  return {
    id: "message-1",
    threadId: "thread-1",
    from: "Broker <broker@example.com>",
    replyTo: null,
    to: "dispatch@carrier.test",
    cc: "",
    subject: "Pickup update",
    date: null,
    messageId: "<message-1@example.com>",
    references: "<earlier@example.com>",
    bodyText: "Update",
    bodyHtml: null,
    labelIds: ["INBOX"],
    attachments: [],
    readBy: [],
    ...overrides,
  };
}

describe("buildReplyDraft", () => {
  it("never promotes email-looking display names or comments into recipients", () => {
    expect(
      buildReplyDraft(
        [
          message({
            from:
              '"billing@trusted.example" (finance@trusted.example) <attacker@evil.example>',
          }),
        ],
        "dispatch@carrier.test"
      )?.to
    ).toBe("attacker@evil.example");
    expect(
      buildReplyDraft(
        [
          message({
            from: String.raw`Attacker <attacker@evil.example> (note \), Victim <victim@trusted.example>)`,
          }),
        ],
        "dispatch@carrier.test"
      )?.to
    ).toBe("attacker@evil.example");
  });

  it("supports quoted display names, comments, and RFC address groups", () => {
    const draft = buildReplyAllDraft(
      [
        message({
          from: '"Broker, Inc." <broker@example.com>',
          to: "Dispatch (primary) <dispatch@carrier.test>",
          cc: "Operations: first@example.com, Second <second@example.com>;",
        }),
      ],
      "dispatch@carrier.test"
    );

    expect(draft).toMatchObject({
      to: "broker@example.com",
      cc: "first@example.com, second@example.com",
    });
  });

  it("rejects malformed or line-injected mailbox headers", () => {
    expect(
      buildReplyDraft(
        [
          message({
            from: "Broker <broker@example.com>\r\nBcc: victim@example.com",
          }),
        ],
        "dispatch@carrier.test"
      )
    ).toBeNull();
    expect(
      buildReplyDraft(
        [message({ from: '"Unclosed <broker@example.com>' })],
        "dispatch@carrier.test"
      )
    ).toBeNull();
    expect(
      buildReplyDraft(
        [
          message({
            from:
              "Sender <sender@example.com>>, Victim <victim@example.com>",
          }),
        ],
        "dispatch@carrier.test"
      )
    ).toBeNull();
  });

  it("targets Reply-To on the latest inbound message", () => {
    const draft = buildReplyDraft(
      [
        message({ id: "older", from: "older@example.com" }),
        message({
          id: "latest",
          replyTo: "Claims Desk <claims@example.com>",
        }),
      ],
      "dispatch@carrier.test"
    );

    expect(draft).toEqual({
      to: "claims@example.com",
      cc: undefined,
      subject: "Re: Pickup update",
      threadId: "thread-1",
      inReplyTo: "<message-1@example.com>",
      references: "<earlier@example.com> <message-1@example.com>",
    });
  });

  it("replies to external recipients when the latest message is outbound", () => {
    const draft = buildReplyDraft(
      [
        message({
          from: "Carrier Dispatch <dispatch@carrier.test>",
          to: "Broker <broker@example.com>, dispatch@carrier.test",
          cc: "Ops <ops@example.com>, BROKER@example.com",
          labelIds: ["SENT"],
          subject: "Re: Pickup update",
        }),
      ],
      "DISPATCH@carrier.test"
    );

    expect(draft).toMatchObject({
      to: "broker@example.com",
      cc: "ops@example.com",
      subject: "Re: Pickup update",
      inReplyTo: "<message-1@example.com>",
    });
  });

  it("falls back from an unusable Reply-To and suppresses self-only replies", () => {
    expect(
      buildReplyDraft(
        [
          message({
            replyTo: "dispatch@carrier.test",
            from: "Broker <broker@example.com>",
          }),
        ],
        "dispatch@carrier.test"
      )?.to
    ).toBe("broker@example.com");

    expect(
      buildReplyDraft(
        [
          message({
            from: "dispatch@carrier.test",
            to: "dispatch@carrier.test",
            labelIds: ["SENT"],
          }),
        ],
        "dispatch@carrier.test"
      )
    ).toBeNull();
  });
});

describe("buildReplyAllDraft", () => {
  it("includes original recipients while excluding self and deduplicating across fields", () => {
    const draft = buildReplyAllDraft(
      [
        message({
          from: "Broker <Broker@Example.com>",
          to: "dispatch@carrier.test, Ops <ops@example.com>, broker@example.com",
          cc: "OPS@example.com, Accounting <accounting@example.com>",
        }),
      ],
      "DISPATCH@carrier.test"
    );

    expect(draft).toMatchObject({
      to: "broker@example.com",
      cc: "ops@example.com, accounting@example.com",
      subject: "Re: Pickup update",
      threadId: "thread-1",
    });
  });

  it("uses Reply-To as primary and does not duplicate it from To or Cc", () => {
    const draft = buildReplyAllDraft(
      [
        message({
          from: "Sender <sender@example.com>",
          replyTo: "Claims <claims@example.com>",
          to: "dispatch@carrier.test, claims@example.com",
          cc: "manager@example.com, CLAIMS@example.com",
        }),
      ],
      "dispatch@carrier.test"
    );

    expect(draft).toMatchObject({
      to: "claims@example.com",
      cc: "manager@example.com",
    });
  });

  it("deduplicates recipients on an outbound conversation", () => {
    const draft = buildReplyAllDraft(
      [
        message({
          from: "Dispatch <dispatch@carrier.test>",
          to: "broker@example.com, BROKER@example.com, dispatch@carrier.test",
          cc: "ops@example.com, broker@example.com",
          labelIds: ["SENT"],
        }),
      ],
      "dispatch@carrier.test"
    );

    expect(draft).toMatchObject({
      to: "broker@example.com",
      cc: "ops@example.com",
    });
  });

  it("returns null when every possible recipient is the connected account", () => {
    expect(
      buildReplyAllDraft(
        [
          message({
            from: "dispatch@carrier.test",
            to: "DISPATCH@carrier.test",
            cc: "dispatch@carrier.test",
            labelIds: ["SENT"],
          }),
        ],
        "dispatch@carrier.test"
      )
    ).toBeNull();
  });
});

describe("buildForwardDraft", () => {
  it("creates a recipient-free new-thread draft with the forwarded message", () => {
    const draft = buildForwardDraft([
      message({
        from: "Broker <broker@example.com>",
        to: "Dispatch <dispatch@carrier.test>",
        cc: "Ops <ops@example.com>",
        date: "2026-07-19T14:30:00.000Z",
        subject: "Pickup update",
        bodyText: "The driver is loaded.",
      }),
    ]);

    expect(draft).toEqual({
      subject: "Fwd: Pickup update",
      body: [
        "---------- Forwarded message ---------",
        "From: Broker <broker@example.com>",
        "Date: 2026-07-19T14:30:00.000Z",
        "Subject: Pickup update",
        "To: Dispatch <dispatch@carrier.test>",
        "Cc: Ops <ops@example.com>",
        "",
        "The driver is loaded.",
      ].join("\n"),
    });
    expect(draft).not.toHaveProperty("threadId");
    expect(draft).not.toHaveProperty("inReplyTo");
    expect(draft).not.toHaveProperty("references");
  });

  it("does not stack another forward prefix and handles an empty thread", () => {
    expect(
      buildForwardDraft([message({ subject: "FW: Existing forward" })])
        ?.subject
    ).toBe("FW: Existing forward");
    expect(buildForwardDraft([])).toBeNull();
  });
});

describe("message-scoped actions", () => {
  it("builds an older card's reply-all and forward from that clicked message", () => {
    const older = message({
      id: "older",
      from: "Older Broker <older@example.com>",
      to: "dispatch@carrier.test, first-ops@example.com",
      subject: "Original pickup question",
      messageId: "<older@example.com>",
      bodyText: "Where is the driver?",
    });
    const latest = message({
      id: "latest",
      from: "New Broker <new@example.com>",
      to: "dispatch@carrier.test, latest-ops@example.com",
      subject: "Different delivery question",
      messageId: "<latest@example.com>",
      bodyText: "Is the vehicle delivered?",
    });

    const actions = buildMessageActionDrafts(
      older,
      "dispatch@carrier.test"
    );

    expect(actions.replyAll).toMatchObject({
      to: "older@example.com",
      cc: "first-ops@example.com",
      subject: "Re: Original pickup question",
      inReplyTo: "<older@example.com>",
    });
    expect(actions.forward).toMatchObject({
      subject: "Fwd: Original pickup question",
    });
    expect(actions.forward?.body).toContain("Where is the driver?");
    expect(actions.forward?.body).not.toContain(latest.bodyText);
  });
});

describe("AI customer-update reply", () => {
  it("keeps the Gmail reply subject and threading metadata when AI changes its subject", () => {
    const reply = buildReplyDraft(
      [message({ subject: "Load 42 status", messageId: "<load-42@example.com>" })],
      "dispatch@carrier.test"
    );
    expect(reply).not.toBeNull();

    const draft = buildCustomerUpdateReplyDraft(reply!, {
      subject: "AI invented a new subject",
      body: "The driver is at pickup.",
      needsInput: [],
    });

    expect(draft).toMatchObject({
      mode: "Reply",
      subject: "Re: Load 42 status",
      threadId: "thread-1",
      inReplyTo: "<load-42@example.com>",
      body: "The driver is at pickup.",
    });
    expect(draft.subject).not.toBe("AI invented a new subject");
  });
});

describe("saved reply CC policy", () => {
  it("strips CC from an outbound-last Reply and preserves AI body content", () => {
    const reply = {
      mode: "Reply" as const,
      to: "broker@example.com",
      cc: "ops@example.com",
      subject: "Re: Load 42",
      threadId: "thread-42",
    };
    const replyAll = { ...reply, mode: "ReplyAll" as const };

    expect(
      buildCcAwareReplyDraft({
        reply,
        replyAll,
        includeCc: false,
        content: { body: "AI-assisted reply" },
      })
    ).toEqual({
      mode: "Reply",
      to: "broker@example.com",
      cc: undefined,
      subject: "Re: Load 42",
      threadId: "thread-42",
      body: "AI-assisted reply",
      bodyHtml: undefined,
    });
  });

  it("uses Reply All recipients only after the CC decision includes them", () => {
    const reply = {
      to: "broker@example.com",
      subject: "Re: Load 42",
      threadId: "thread-42",
    };
    const replyAll = {
      ...reply,
      cc: "ops@example.com",
    };

    expect(
      buildCcAwareReplyDraft({
        reply,
        replyAll,
        includeCc: true,
      })
    ).toEqual({
      mode: "ReplyAll",
      to: "broker@example.com",
      cc: "ops@example.com",
      subject: "Re: Load 42",
      threadId: "thread-42",
    });
  });
});
