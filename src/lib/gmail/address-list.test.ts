import { describe, expect, it } from "vitest";
import { parseMailboxAddresses } from "@/lib/gmail/address-list";

describe("parseMailboxAddresses", () => {
  it("parses ordinary mailbox lists and deduplicates case-insensitively", () => {
    expect(
      parseMailboxAddresses(
        'Broker <Broker@Example.com>, "Ops, Team" <ops@example.com>, broker@example.com'
      )
    ).toEqual(["broker@example.com", "ops@example.com"]);
  });

  it("uses only the addr-spec inside angle brackets", () => {
    expect(
      parseMailboxAddresses(
        '"billing@trusted.example" (finance@trusted.example) <attacker@evil.example>'
      )
    ).toEqual(["attacker@evil.example"]);
  });

  it("honors quoted-pairs inside comments without promoting comment addresses", () => {
    expect(
      parseMailboxAddresses(
        String.raw`Attacker <attacker@evil.example> (note \), Victim <victim@trusted.example>)`
      )
    ).toEqual(["attacker@evil.example"]);
  });

  it("parses groups and removes comments without extracting their contents", () => {
    expect(
      parseMailboxAddresses(
        "Team: first@example.com (old@example.com), Second <second@example.com>;"
      )
    ).toEqual(["first@example.com", "second@example.com"]);
  });

  it("fails closed for malformed syntax and header injection", () => {
    expect(
      parseMailboxAddresses("Broker <broker@example.com>\nBcc: victim@example.com")
    ).toEqual([]);
    expect(parseMailboxAddresses('"Unclosed <broker@example.com>')).toEqual([]);
    expect(parseMailboxAddresses("Display billing@example.com")).toEqual([]);
    expect(parseMailboxAddresses("<one@example.com> <two@example.com>")).toEqual(
      []
    );
    expect(
      parseMailboxAddresses(
        "Sender <sender@example.com> trailing@example.com"
      )
    ).toEqual([]);
    expect(
      parseMailboxAddresses(
        "Sender <sender@example.com>), Victim <victim@example.com>"
      )
    ).toEqual([]);
    expect(
      parseMailboxAddresses(
        "Sender <sender@example.com>>, Victim <victim@example.com>"
      )
    ).toEqual([]);
    expect(
      parseMailboxAddresses(
        "Sender <<sender@example.com>>, Victim <victim@example.com>"
      )
    ).toEqual([]);
  });
});
