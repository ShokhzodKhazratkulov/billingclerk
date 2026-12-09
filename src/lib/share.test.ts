import { describe, it, expect, vi, afterEach } from "vitest";
import { pickShareMode, statementShareData, shareStatement } from "./share";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pickShareMode", () => {
  it("prefers file-share whenever files can be shared", () => {
    expect(pickShareMode({ canShareFiles: true, canShare: true, hasClipboard: true })).toBe("file-share");
    expect(pickShareMode({ canShareFiles: true, canShare: false, hasClipboard: false })).toBe("file-share");
  });

  it("falls back to link-share when only navigator.share exists", () => {
    expect(pickShareMode({ canShareFiles: false, canShare: true, hasClipboard: true })).toBe("link-share");
    expect(pickShareMode({ canShareFiles: false, canShare: true, hasClipboard: false })).toBe("link-share");
  });

  it("falls back to clipboard when neither share API is available", () => {
    expect(pickShareMode({ canShareFiles: false, canShare: false, hasClipboard: true })).toBe("clipboard");
    expect(pickShareMode({ canShareFiles: false, canShare: false, hasClipboard: false })).toBe("clipboard");
  });
});

describe("statementShareData", () => {
  it("prefers the statement number for the filename when present", () => {
    const data = statementShareData({
      driverName: "Habibullo Karimov",
      periodLabel: "Jun 29, 2026 – Jul 5, 2026",
      statementNumber: 1042,
    });
    expect(data.filename).toBe("statement-1042.pdf");
    expect(data.title).toBe("Settlement statement — Habibullo Karimov");
    expect(data.text).toBe("Settlement statement for Habibullo Karimov, Jun 29, 2026 – Jul 5, 2026.");
  });

  it("falls back to a sanitized period label when statementNumber is null/undefined", () => {
    expect(statementShareData({
      driverName: "Ravshan",
      periodLabel: "Jun 29, 2026 – Jul 5, 2026",
      statementNumber: null,
    }).filename).toBe("statement-Jun-29-2026-Jul-5-2026.pdf");

    expect(statementShareData({
      driverName: "Ravshan",
      periodLabel: "Jun 29, 2026 – Jul 5, 2026",
    }).filename).toBe("statement-Jun-29-2026-Jul-5-2026.pdf");
  });

  it("never produces an empty filename token", () => {
    expect(statementShareData({ driverName: "X", periodLabel: "!!!", statementNumber: null }).filename)
      .toBe("statement-statement.pdf");
  });
});

describe("shareStatement", () => {
  const meta = { driverName: "Habibullo Karimov", periodLabel: "Jun 29 – Jul 5, 2026", statementNumber: 1042 };
  const fetchUrl = "/api/settlements/statement?id=abc&download=1";
  const pageUrl = "/settlements/abc/statement";

  it("fetches the PDF, builds a File, and calls navigator.share with files when file-share is supported", async () => {
    const blob = new Blob(["%PDF-1.7 fake"], { type: "application/pdf" });
    const fetchMock = vi.fn(async () => new Response(blob, { status: 200 }));
    type FileShareCall = { files: File[]; title: string; text: string };
    const shareMock = vi.fn((...args: [FileShareCall]) => Promise.resolve(args[0]).then(() => undefined));
    const canShareMock = vi.fn(() => true);
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { share: shareMock, canShare: canShareMock });

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "shared" });
    expect(fetchMock).toHaveBeenCalledWith(fetchUrl, { credentials: "include" });
    expect(shareMock).toHaveBeenCalledTimes(1);
    const call = shareMock.mock.calls[0][0];
    expect(call.files).toHaveLength(1);
    expect(call.files[0].name).toBe("statement-1042.pdf");
    expect(call.files[0].type).toBe("application/pdf");
    expect(call.title).toBe("Settlement statement — Habibullo Karimov");
  });

  it("swallows AbortError (user closed the native share sheet) as cancelled, not an error", async () => {
    const blob = new Blob(["%PDF-1.7 fake"], { type: "application/pdf" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(blob, { status: 200 })));
    const abortError = Object.assign(new Error("The user aborted a request."), { name: "AbortError" });
    vi.stubGlobal("navigator", {
      share: vi.fn(async () => { throw abortError; }),
      canShare: vi.fn(() => true),
    });

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "cancelled" });
  });

  it("falls back to link-share (URL, no file) when canShare({files}) is unsupported but navigator.share exists", async () => {
    const shareMock = vi.fn(async () => undefined);
    // canShare exists but returns false for this file (no file-share support) —
    // fetch should still run (probe attempted) but the share call carries no files.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob(["x"]), { status: 200 })));
    vi.stubGlobal("navigator", { share: shareMock, canShare: vi.fn(() => false) });

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "shared" });
    expect(shareMock).toHaveBeenCalledWith({ title: expect.any(String), text: expect.any(String), url: pageUrl });
  });

  it("returns unsupported when neither share nor canShare exist on navigator", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", {});

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "unsupported" });
    // No canShare probe available → never fetches the PDF for nothing.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an error result (never throws) when the fetch response is not ok", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
    vi.stubGlobal("navigator", { share: vi.fn(), canShare: vi.fn(() => true) });

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "error", message: "Failed to fetch statement (500)" });
  });

  it("returns an error result when navigator.share itself rejects with a non-Abort error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob(["x"]), { status: 200 })));
    vi.stubGlobal("navigator", {
      share: vi.fn(async () => { throw new Error("boom"); }),
      canShare: vi.fn(() => true),
    });

    const result = await shareStatement({ fetchUrl, pageUrl, meta });

    expect(result).toEqual({ outcome: "error", message: "boom" });
  });
});
