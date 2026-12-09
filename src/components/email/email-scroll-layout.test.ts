import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workspace = readFileSync(
  new URL("./email-workspace.tsx", import.meta.url),
  "utf8"
);
const list = readFileSync(
  new URL("./email-thread-list.tsx", import.meta.url),
  "utf8"
);

describe("Email workspace scroll containment", () => {
  it("gives both split panes a definite clipped height", () => {
    expect(workspace).toContain(
      '"grid min-h-0 flex-1 overflow-hidden"'
    );
    expect(workspace.match(/"h-full min-h-0 overflow-hidden"/g)).toHaveLength(
      2
    );
  });

  it("anchors the thread list before its inner overflow scroller", () => {
    expect(list).toContain(
      'className="flex h-full min-h-0 flex-col border-r"'
    );
    expect(list).toContain(
      'className="min-h-0 flex-1 overflow-y-auto [content-visibility:auto]"'
    );
  });
});
