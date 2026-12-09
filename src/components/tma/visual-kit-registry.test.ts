import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

describe("tmaVisualKitCatalog", () => {
  it("all image kits point to existing public assets", () => {
    const missing = Object.entries(tmaVisualKitCatalog)
      .map(([id, kit]) => [id, kit] as const)
      .filter(([, kit]) => kit.kind === "image")
      .map(([id, kit]) => [id, kit.imageSrc])
      .filter((entry): entry is [string, string] => Boolean(entry[1]))
      .filter((entry): entry is [string, string] => {
        const imageSrc = entry[1]!;
        const relative = imageSrc.replace(/^\//, "");
        const fsPath = path.join(process.cwd(), "public", relative);
        return !fs.existsSync(fsPath);
      })
      .map(([id]) => id);

    expect(missing).toEqual([]);
  });

  // Guards against a future art regen silently producing duplicate images
  // across kits (the exact bug that shipped all 9 image kits as byte-copies
  // of car-frame reference photos — every image kit must reference distinct
  // art, not just an existing file).
  it("every image kit references distinct art (no duplicate files)", () => {
    const imageKits = Object.entries(tmaVisualKitCatalog).filter(([, kit]) => kit.kind === "image");

    const hashes = new Set(
      imageKits
        .map(([, kit]) => kit.imageSrc)
        .filter((imageSrc): imageSrc is string => Boolean(imageSrc))
        .map((imageSrc) => {
          const relative = imageSrc.replace(/^\//, "");
          const fsPath = path.join(process.cwd(), "public", relative);
          const contents = fs.readFileSync(fsPath);
          return crypto.createHash("sha256").update(contents).digest("hex");
        })
    );

    expect(hashes.size).toBe(imageKits.length);
  });
});
