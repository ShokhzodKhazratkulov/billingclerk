import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PRIMITIVES = [
  "avatar",
  "badge",
  "card",
  "checkbox",
  "input",
  "label",
  "progress",
  "radio-group",
  "separator",
  "skeleton",
  "switch",
  "textarea",
] as const;

function source(name: (typeof PRIMITIVES)[number]): string {
  return readFileSync(
    resolve(process.cwd(), `src/components/kit/${name}.tsx`),
    "utf8"
  );
}

describe("primitive migration source boundaries", () => {
  it.each(PRIMITIVES)("keeps %s free of Radix and CVA", (name) => {
    const content = source(name);
    expect(content).not.toMatch(/from\s+["']radix-ui["']/);
    expect(content).not.toMatch(/from\s+["']class-variance-authority["']/);
  });

  it.each(PRIMITIVES)("does not mount a nested provider in %s", (name) => {
    const content = source(name);
    expect(content).not.toMatch(/\bConfigProvider\b/);
    expect(content).not.toMatch(/<Form(?:\s|\.)/);
  });

  it("uses Ant components for visual widgets and native semantics where safer", () => {
    expect(source("avatar")).toMatch(/Avatar as AntdAvatar/);
    expect(source("badge")).toMatch(/import \{ Tag/);
    expect(source("card")).toMatch(/Card as AntdCard/);
    expect(source("checkbox")).toMatch(/Checkbox as AntdCheckbox/);
    expect(source("input")).toMatch(/Input as AntdInput/);
    expect(source("progress")).toMatch(/Progress as AntdProgress/);
    expect(source("radio-group")).toMatch(/Radio as AntdRadio/);
    expect(source("skeleton")).toMatch(/Skeleton as AntdSkeleton/);
    expect(source("switch")).toMatch(/Switch as AntdSwitch/);
    expect(source("textarea")).toMatch(/Input as AntdInput/);

    expect(source("label")).toContain("<label");
    expect(source("separator")).toContain('role={decorative ? "none" : "separator"}');
    expect(source("checkbox")).toContain('role: "checkbox"');
  });

  it("does not restore the unused shadcn-style Card compound surface", () => {
    expect(source("card")).not.toMatch(
      /\bCard(?:Header|Title|Description|Action|Content|Footer)\b/
    );
  });
});
