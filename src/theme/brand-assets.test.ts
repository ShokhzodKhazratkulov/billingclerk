import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// Electric Blue rebrand recolor (owner-approved, 2026-08-16): geometry unchanged,
// cyan slot fills replaced with Electric Blue via deterministic ImageMagick recolor.
// Antialias-fringe fix (owner-approved, 2026-08-16): the recolor above only matched
// opaque pixels; partial-alpha edge pixels still carried old-cyan RGB. Re-pinned
// after remapping every alpha>0 pixel near an old-cyan anchor to its Electric Blue
// target, alpha preserved, geometry/dimensions unchanged.
const APPROVED_MARK_SHA256 = "3de8899d4f4742cefa4451e6b07064dc87c961aed09f378355af047c23aab31f";
const FAVICON_ICO_SHA256 = "3c79f511ff93224ef4deade804d3fc6dadcf5e70c25167aa278a67459592076c";
const MARK_PATH = resolve(process.cwd(), "public/brand/haulspan-mark.png");

function digest(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function embeddedPng(svg: string): Buffer {
  const match = svg.match(/href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
  expect(match, "asset must embed the approved PNG source").not.toBeNull();
  return Buffer.from(match![1]!, "base64");
}

interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

function paeth(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const aboveDistance = Math.abs(estimate - above);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function decodeRgbaPng(png: Buffer): DecodedPng {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  expect(png[24], "brand source must stay 8-bit").toBe(8);
  expect(png[25], "brand source must stay RGBA").toBe(6);
  expect(png[28], "brand source must stay non-interlaced").toBe(0);

  const idat: Buffer[] = [];
  let offset = 8;
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString("ascii");
    if (type === "IDAT") idat.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }

  const inflated = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const rgba = new Uint8Array(stride * height);
  let inputOffset = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inputOffset++]!;
    if (filter < 0 || filter > 4) throw new Error(`Unsupported PNG filter ${filter}`);
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[inputOffset++]!;
      const outputIndex = y * stride + x;
      const left = x >= 4 ? rgba[outputIndex - 4]! : 0;
      const above = y > 0 ? rgba[outputIndex - stride]! : 0;
      const upperLeft = y > 0 && x >= 4 ? rgba[outputIndex - stride - 4]! : 0;
      const predictor =
        filter === 0
          ? 0
          : filter === 1
            ? left
            : filter === 2
              ? above
              : filter === 3
                ? Math.floor((left + above) / 2)
                : paeth(left, above, upperLeft);
      rgba[outputIndex] = (raw + predictor) & 0xff;
    }
  }

  return { width, height, rgba };
}

function alphaBounds(image: DecodedPng): { x: number; y: number; width: number; height: number } {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.rgba[(y * image.width + x) * 4 + 3]! === 0) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function scaledAlpha(image: DecodedPng, targetWidth: number): { width: number; height: number; alpha: Uint8Array } {
  const bounds = alphaBounds(image);
  const targetHeight = Math.max(1, Math.round((bounds.height * targetWidth) / bounds.width));
  const alpha = new Uint8Array(targetWidth * targetHeight);
  for (let y = 0; y < targetHeight; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      const sourceX = bounds.x + Math.min(bounds.width - 1, Math.floor(((x + 0.5) * bounds.width) / targetWidth));
      const sourceY = bounds.y + Math.min(bounds.height - 1, Math.floor(((y + 0.5) * bounds.height) / targetHeight));
      alpha[y * targetWidth + x] = image.rgba[(sourceY * image.width + sourceX) * 4 + 3]!;
    }
  }
  return { width: targetWidth, height: targetHeight, alpha };
}

function visibleComponents(image: { width: number; height: number; alpha: Uint8Array }): number {
  const visited = new Uint8Array(image.alpha.length);
  let components = 0;
  for (let start = 0; start < image.alpha.length; start += 1) {
    if (visited[start] || image.alpha[start]! < 128) continue;
    components += 1;
    const stack = [start];
    visited[start] = 1;
    while (stack.length > 0) {
      const current = stack.pop()!;
      const x = current % image.width;
      const y = Math.floor(current / image.width);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (Math.abs(dx) + Math.abs(dy) !== 1) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextX >= image.width || nextY < 0 || nextY >= image.height) continue;
          const next = nextY * image.width + nextX;
          if (visited[next] || image.alpha[next]! < 128) continue;
          visited[next] = 1;
          stack.push(next);
        }
      }
    }
  }
  return components;
}

describe("Haulspan approved web assets", () => {
  it("pins the supplied raster geometry and dimensions", () => {
    const mark = readFileSync(MARK_PATH);
    expect(digest(mark)).toBe(APPROVED_MARK_SHA256);
    expect(mark.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(mark.readUInt32BE(16)).toBe(512);
    expect(mark.readUInt32BE(20)).toBe(128);

    const decoded = decodeRgbaPng(mark);
    expect(alphaBounds(decoded)).toEqual({ x: 89, y: 40, width: 334, height: 48 });
    const colorCounts = new Map<string, number>();
    for (let index = 0; index < decoded.rgba.length; index += 4) {
      if (decoded.rgba[index + 3]! < 250) continue;
      const color = `#${[decoded.rgba[index], decoded.rgba[index + 1], decoded.rgba[index + 2]]
        .map((channel) => channel!.toString(16).padStart(2, "0"))
        .join("")}`.toUpperCase();
      colorCounts.set(color, (colorCounts.get(color) ?? 0) + 1);
    }
    for (const color of ["#1736C4", "#2952F5", "#6E8CFB", "#A5B8FD"]) {
      expect(colorCounts.get(color), `${color} slot fill`).toBeGreaterThan(2_500);
    }

    for (const targetWidth of [16, 32, 64]) {
      expect(
        visibleComponents(scaledAlpha(decoded, targetWidth)),
        `${targetWidth}px mark must retain four visible slots`
      ).toBe(4);
    }
  });

  it("derives every SVG from the byte-exact approved raster, without invented paths", () => {
    const mark = readFileSync(MARK_PATH);
    for (const path of [
      "public/brand/haulspan-mark.svg",
      "public/brand/haulspan-mark-inverse.svg",
      "public/brand/favicon.svg",
      "src/app/icon.svg",
    ]) {
      const svg = readFileSync(resolve(process.cwd(), path), "utf8");
      expect(svg).toMatch(/^<!-- GENERATED — DO NOT EDIT -->/);
      expect(embeddedPng(svg).equals(mark), path).toBe(true);
      expect(svg, path).not.toContain("<path");
    }

    const normal = readFileSync(resolve(process.cwd(), "public/brand/haulspan-mark.svg"), "utf8");
    expect(normal).toContain('viewBox="89 40 334 48"');

    const inverse = readFileSync(
      resolve(process.cwd(), "public/brand/haulspan-mark-inverse.svg"),
      "utf8"
    );
    expect(inverse).toContain('style="mask-type:alpha"');
    expect(inverse).toContain('fill="#FFFFFF"');

    const favicon = readFileSync(resolve(process.cwd(), "public/brand/favicon.svg"), "utf8");
    expect(favicon).toContain('viewBox="0 0 64 64"');
    expect(favicon).toContain('viewBox="89 40 334 48"');
    expect(favicon).toContain('fill="#0B1220"');
  });

  it("keeps generated SVG assets clean", () => {
    expect(() =>
      execFileSync(process.execPath, ["scripts/generate-brand-assets.mjs", "--check"], {
        cwd: process.cwd(),
        stdio: "pipe",
      })
    ).not.toThrow();
  });

  it("replaces the file-convention favicon with the approved two-size export", () => {
    const favicon = readFileSync(resolve(process.cwd(), "src/app/favicon.ico"));
    expect(digest(favicon)).toBe(FAVICON_ICO_SHA256);
    expect(favicon.readUInt16LE(0)).toBe(0);
    expect(favicon.readUInt16LE(2)).toBe(1);
    expect(favicon.readUInt16LE(4)).toBe(2);
    expect([favicon[6], favicon[22]]).toEqual([32, 16]);
    expect([favicon[7], favicon[23]]).toEqual([32, 16]);
  });
});
