import { beforeEach, describe, expect, it, vi } from "vitest";
import { InputFile } from "grammy";

const sendDocument = vi.fn();
const ensureDriverBot = vi.fn(async () => ({ api: { sendDocument } }));

vi.mock("@/lib/telegram/driver-bot", () => ({ ensureDriverBot: () => ensureDriverBot() }));

import { sendDriverStatementPdf } from "./send-driver";

beforeEach(() => vi.clearAllMocks());

describe("sendDriverStatementPdf", () => {
  it("uploads the exact PDF bytes with the requested filename and content protection", async () => {
    const pdf = Buffer.from("%PDF-statement");
    await sendDriverStatementPdf("123", pdf, "statement-42.pdf", "Settlement statement #42");
    expect(sendDocument).toHaveBeenCalledWith(
      123,
      expect.any(InputFile),
      { caption: "Settlement statement #42", protect_content: true }
    );
    const file = sendDocument.mock.calls[0][1] as InputFile;
    expect(file.filename).toBe("statement-42.pdf");
    await expect(file.toRaw()).resolves.toEqual(pdf);
  });
});
