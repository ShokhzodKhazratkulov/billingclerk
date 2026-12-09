import { describe, it, expect } from "vitest";
import {
  isDocumentLikeText,
  MIN_DOCUMENT_LENGTH,
} from "./is-document-text";

/**
 * The STRICT document gate. The asymmetry is the whole point: a false positive
 * mints a LOAD (money write) from a command/question/forwarded note, so every
 * prose-shaped input MUST be rejected, and only an unmistakable FORM-STRUCTURED
 * document (labeled "Label: value" fields) may fire. Money/keywords appearing in
 * a sentence are NOT enough — that is exactly the false-positive class these
 * tests pin down.
 */

// A realistic pasted rate-con: labeled fields galore + money + VIN, well over
// 200 chars. MUST fire.
const REAL_RATECON = `RATE CONFIRMATION - Load #RC-88213
Broker: Coyote Logistics
MC# 561234

Pickup: Chicago, IL 60601
Pickup Date: 2026-07-12
Origin Address: 200 W Adams St, Chicago, IL

Delivery: Dallas, TX 75201
Destination Address: 1500 Marilla St, Dallas, TX

Vehicle: 2022 Freightliner Cascadia
VIN: 1FUJGLDR8CLBP1234
Commodity: General Freight
Weight: 42000 lbs
Miles: 925

Total Rate: $2,450.00
Payment Terms: Net 30`;

// A shorter address-block tender: fewer labels (Origin/Destination/Pickup/
// Delivery), but money corroborates → fires (≥2 labels + money).
const ADDRESS_BLOCK_WITH_MONEY = `New load for you:
Origin: 4501 Industrial Pkwy, Atlanta GA 30336
Destination: 8800 Logistics Dr, Memphis TN 38118
Pickup window: Monday 8am - 2pm
Delivery: Wednesday by noon
Agreed rate: $1,875.50 net 30
Please confirm you can cover this and reply with your driver info.`;

// A genuine rate-con with the rate OMITTED (TBD): no money at all, but the
// labeled-field DENSITY (≥3) makes it unmistakably a document → fires on
// structure alone. Guards the recall side of the precision-first tuning.
const MONEYLESS_RATECON = `RATE CONFIRMATION
Broker: Coyote Logistics
MC# 561234
Pickup: Chicago, IL 60601
Delivery: Dallas, TX 75201
Vehicle: 2022 Freightliner Cascadia
Commodity: General Freight
Weight: 42000 lbs
Payment Terms: Net 30 (rate TBD, will confirm)`;

describe("isDocumentLikeText — fires on real documents", () => {
  it("fires on a full pasted rate-con (labeled fields + money + VIN)", () => {
    expect(REAL_RATECON.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(REAL_RATECON)).toBe(true);
  });

  it("fires on a shorter address-block tender (≥2 labels + money, no VIN)", () => {
    expect(ADDRESS_BLOCK_WITH_MONEY.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(ADDRESS_BLOCK_WITH_MONEY)).toBe(true);
  });

  it("fires on a rate-con with the rate OMITTED (≥3 labels, structure alone)", () => {
    expect(MONEYLESS_RATECON.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    // No money token at all, but 3+ labeled fields → still a document.
    expect(isDocumentLikeText(MONEYLESS_RATECON)).toBe(true);
  });
});

describe("isDocumentLikeText — NEVER fires on commands", () => {
  it("does NOT fire on 'mark 1234 paid' (short, bare number is not money)", () => {
    expect(isDocumentLikeText("mark 1234 paid")).toBe(false);
  });

  it("does NOT fire on 'show overdue loads for this week' (short, no money)", () => {
    expect(isDocumentLikeText("show overdue loads for this week")).toBe(false);
  });

  it("does NOT fire on a command WITH a dollar amount (single signal): 'invoice 1234 for $500 please'", () => {
    // Money present, but no labeled fields → must NOT fire. A command that
    // happens to name a dollar amount stays a command.
    expect(isDocumentLikeText("invoice 1234 for $500 please")).toBe(false);
  });

  it("does NOT fire on a LONG command that names a dollar amount (no form structure)", () => {
    // Even at document LENGTH, prose that names a dollar amount but has no
    // labeled "Label: value" fields is not a document. This one is deliberately
    // rich with logistics WORDS (broker, pickup, delivery, carrier) to prove the
    // fix: keyword-in-a-sentence never counts — only a labeled field does.
    const longCommand =
      "please go ahead and remind the broker about that pickup for $500 " +
      "and confirm delivery with the carrier once you have checked the miles ".repeat(3);
    expect(longCommand.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(longCommand)).toBe(false);
  });

  it("never fires on a slash-command, even a long document-shaped one", () => {
    expect(isDocumentLikeText(`/${REAL_RATECON}`)).toBe(false);
  });
});

/**
 * F1/F2/F3 REGRESSION PINS — the adversarial prose the old keyword-anywhere gate
 * mis-fired on. Each is a realistic dispatcher message (reminder, payment
 * question, "already paid" note, driver status chat, forwarded broker email)
 * that names money and logistics words IN SENTENCES but has NO labeled fields.
 * Every one MUST be rejected: firing any of these mints a Load from a message.
 */
describe("isDocumentLikeText — NEVER fires on natural-language prose (F1/F2/F3)", () => {
  it("F1: a reminder about a broker + a rate ($500) does NOT fire", () => {
    const s =
      "Hi, could you please remind the broker over at Coyote Logistics about " +
      "load 31579-66768? The rate we agreed on was $500 for the pickup in " +
      "Cortland OH. I want to make sure they have not forgotten about us and " +
      "that everything is still on track for the delivery next week sometime.";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("F1: a payment question naming money + 'delivery'/'broker'/'carrier' does NOT fire", () => {
    const s =
      "Did we ever get paid for that Memphis delivery? I think the broker owed " +
      "us $1,875.00 and I have not seen it come through on the bank statement " +
      "yet. Can you double check with the carrier and let me know what you find " +
      "out about it today?";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("F1: an 'I already paid the carrier $1,250.00' note does NOT fire", () => {
    const s =
      "I already paid the carrier the $1,250.00 we agreed on for that run last " +
      "week, so please make a note of that in the system when you get a chance. " +
      "I do not want us to accidentally pay them twice for the same delivery " +
      "down the road.";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("F2: a multiline driver status chat with NO money does NOT fire", () => {
    // ≥4 lines + logistics keywords (delivery, broker, pickup, rate, miles) but
    // all in sentences, no labeled fields and no money → must NOT fire.
    const s =
      "hey boss i finished the delivery in atlanta this morning\n" +
      "the broker was asking about the next pickup and when it would be ready\n" +
      "i told them we would confirm the rate later once you check the miles\n" +
      "also the truck needs an oil change soon so keep that in mind";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("F3: a forwarded broker email pasted for discussion does NOT fire", () => {
    // Money ($2,450) + keywords (dispatch, carrier, broker, load) + 4 lines, but
    // its keywords are in sentences and 'From:' is not a document field → the
    // gate cannot be tricked into minting a Load from a forwarded note.
    const s =
      "Forwarding this for your records:\n" +
      "From: dispatch@coyotelogistics.com\n" +
      "Hi, we have a load from Chicago to Dallas at $2,450 net 30. Can your " +
      "carrier cover it?\n" +
      "I already told them no but wanted you to see the rate.";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });
});

describe("isDocumentLikeText — length boundary", () => {
  it("does NOT fire at 199 chars even with labeled fields + money", () => {
    const almost = `Pickup: Chicago\nDelivery: Dallas\nRate: $2,450.00\nVIN: 1FUJGLDR8CLBP1234\nBroker: Coyote\nMC# 561234`;
    const padded = almost.padEnd(199, "x").slice(0, 199);
    expect(padded.length).toBe(199);
    expect(isDocumentLikeText(padded)).toBe(false);
  });

  it("CAN fire at exactly 200 chars when the structure is present", () => {
    // Labeled fields (Pickup:/Delivery:/Rate:/Broker:) + money, exactly 200 chars.
    const body =
      "Pickup: Chicago IL\nDelivery: Dallas TX\nRate: $2,450.00\nBroker: Coyote\n" +
      "notes ".repeat(30);
    const at200 = body.slice(0, 200);
    expect(at200.length).toBe(200);
    expect(isDocumentLikeText(at200)).toBe(true);
  });
});

describe("isDocumentLikeText — money/VIN alone never fire (structure required)", () => {
  const pad = (s: string) => (s + " ").repeat(60).slice(0, 260); // long, ONE line

  it("money ALONE (long, one line, no labeled fields) does not fire", () => {
    const s = pad("the amount is $1,234.56");
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("a lone keyword in prose (long, one line, no labeled fields) does not fire", () => {
    const s = pad("we discussed the delivery arrangements with the broker earlier today");
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("≥4 prose lines with keywords but no labeled fields does not fire", () => {
    const s =
      "we talked about the delivery to atlanta with the broker this morning\n" +
      "the carrier wanted to know about the next pickup and the rate on it\n" +
      "i said we would sort out the miles and the weight once you were free\n" +
      "let me know a good time to go over all of it together with them soon";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("a VIN ALONE (long, one line, no labeled fields) does not fire", () => {
    const s = pad("the code on the sticker was 1FUJGLDR8CLBP1234 apparently");
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });
});

describe("isDocumentLikeText — signal detection edges", () => {
  it("a bare integer is NOT money (so a labeled ref-only note does not fire)", () => {
    // Two labeled 'Reference:' style lines but no money/VIN → below the money
    // corroboration and below the ≥3 structural bar → does not fire.
    const s =
      "reference number 1234 for the account listed on file with them\n" +
      "note: please follow up when you next get the chance to do so\n" +
      "reminder: this is only a reference not an actual booking yet ok\n" +
      "thanks a lot and talk soon whenever you happen to be free again";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(false);
  });

  it("a decimal cents amount counts as money on a labeled-field document", () => {
    // ≥3 labeled fields (Pickup:/Delivery:/Rate:) → fires on structure; the
    // decimal rate (1875.00, no $) corroborates but isn't even needed here.
    const s =
      "Pickup: first city, early monday morning as scheduled below\n" +
      "Delivery: second city, expected by wednesday around noon time\n" +
      "Rate: 1875.00 flat for the whole run, all in, no extra fees\n" +
      "Broker: please confirm coverage today so we can lock it in";
    expect(s.length).toBeGreaterThanOrEqual(MIN_DOCUMENT_LENGTH);
    expect(isDocumentLikeText(s)).toBe(true);
  });

  it("non-string input is safely false", () => {
    // Defensive: the gate is called on ctx.message?.text which is a string in the
    // handler, but the contract tolerates a bad arg without throwing.
    expect(isDocumentLikeText(undefined as unknown as string)).toBe(false);
    expect(isDocumentLikeText(null as unknown as string)).toBe(false);
  });
});
