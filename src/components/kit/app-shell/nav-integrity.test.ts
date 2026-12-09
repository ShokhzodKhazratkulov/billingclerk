import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NAV } from "@/lib/nav";

/**
 * antd migration plan §5 P1 — nav-item config integrity. AppShell v2
 * (kit/app-shell) renders every `NAV` href (plus the standalone "/settings"
 * item) as a real antd `Menu` navigation link; a href with no corresponding
 * `src/app/<route>` directory would be a silent dead link in BOTH the
 * legacy and v2 shells, but this test lives with the v2 rebuild since it is
 * the change under test here.
 */
const appRoot = resolve(process.cwd(), "src", "app");

function routeDirFor(href: string): string {
  if (href === "/") return appRoot;
  // Strip the leading slash and join what's left onto src/app/ — this works
  // for both a single top-level segment (e.g. "/billing" -> src/app/billing)
  // and a nested route (e.g. "/decisions/evidence", "/safety/roadside"):
  // `path.join` treats the remaining internal slashes as ordinary separators,
  // so it resolves straight to the nested app directory either way.
  return join(appRoot, href.replace(/^\//, ""));
}

describe("NAV route integrity (every sidebar href resolves to a real app dir)", () => {
  it("every NAV href has a corresponding src/app directory", () => {
    const missing = NAV.filter((item) => !existsSync(routeDirFor(item.href)));
    expect(missing.map((item) => item.href)).toEqual([]);
  });

  it("the standalone Settings item (rendered outside NAV, both shells) resolves too", () => {
    expect(existsSync(routeDirFor("/settings"))).toBe(true);
  });

  it("NAV hrefs are unique (duplicate hrefs would collide as antd Menu keys)", () => {
    const hrefs = NAV.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("forwards Ant Menu keyboard activation to the real navigation links", () => {
    const items = readFileSync(
      resolve(process.cwd(), "src/components/kit/app-shell/nav-items.tsx"),
      "utf8"
    );
    const shell = readFileSync(
      resolve(process.cwd(), "src/components/kit/app-shell/index.tsx"),
      "utf8"
    );

    expect(items).toContain("onClick: forwardMenuActivationToLink");
    expect(items).toContain("tabIndex={-1}");
    expect(items).toContain('event.key !== " "');
    expect(shell.match(/onKeyDown=\{activateNavMenuItemOnSpace\}/g)).toHaveLength(4);
  });

  it("keeps organization switching reachable below extra-wide desktop widths", () => {
    const shell = readFileSync(
      resolve(process.cwd(), "src/components/kit/app-shell/index.tsx"),
      "utf8"
    );

    expect(shell.match(/<OrganizationSwitcher \/>/g)).toHaveLength(1);
    expect(shell).not.toContain('className="hidden 2xl:block"');
  });
});
