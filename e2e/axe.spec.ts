/**
 * Automated accessibility regression net (Phase 1, additive).
 *
 * For each core authenticated route we run axe-core (via @axe-core/playwright)
 * against the WCAG 2.0/2.1 Level A + AA rule tags and FAIL the build on any
 * violation whose impact is "critical" or "serious". Moderate/minor findings
 * are reported to the test log but tolerated for now — this establishes a
 * high-signal floor without demanding a full WCAG sweep in one phase.
 *
 * This is a WIRING/REGRESSION guard, not an exhaustive audit: axe catches the
 * machine-detectable share of WCAG (missing labels, color contrast, ARIA
 * misuse, landmark/heading structure), which is exactly the class of defect a
 * design-kit migration is most likely to regress. Manual-only criteria (focus
 * order sense, meaningful alt copy) are out of scope here.
 *
 * Auth: like every spec, this starts authenticated via the seeded, signed
 * session cookie from global-setup (playwright.config use.storageState). No
 * OAuth, no login route.
 *
 * No core route has a color-contrast waiver. Semantic foregrounds stay opaque;
 * the visual-system contract uses surfaces and borders—not text opacity—to
 * express hierarchy.
 */
import type { APIRequestContext, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, db } from "./fixtures";
import { assertE2EAllowed } from "./env-guard";
import { toCSVDecimal } from "@/lib/money";

/** Impact levels that FAIL the suite. Moderate/minor are logged, not failed. */
const BLOCKING_IMPACTS = new Set(["critical", "serious"]);

/** WCAG A + AA machine-checkable rule tags. */
const WCAG_TAGS = ["wcag2a", "wcag2aa"] as const;

/**
 * Routes under audit. `settle()` gives each page a beat to finish its client
 * data fetch (TanStack Query) so axe scans the populated DOM, not a skeleton —
 * a skeleton would hide the real controls a11y issues live on.
 */
const ROUTES = [
  { path: "/", name: "cockpit dashboard", disableRules: [] as string[], heading: null },
  { path: "/dispatch", name: "dispatch board", disableRules: [] as string[], heading: null },
  { path: "/billing", name: "billing", disableRules: [] as string[], heading: null },
  { path: "/billing?tab=payments", name: "billing payments", disableRules: [] as string[], heading: null },
  // These three (#18) had NO real functional or a11y e2e before this bundle — a
  // client-side exception on mount would have shipped undetected. `heading` is
  // the stable <h1> each page renders via PageHeader (page-header.tsx), asserted
  // below as a minimal functional check beyond "the shell mounted".
  { path: "/reports", name: "reports", disableRules: [] as string[], heading: "Reports" },
  { path: "/jobs", name: "jobs", disableRules: [] as string[], heading: "Processing activity" },
  { path: "/settings", name: "settings", disableRules: [] as string[], heading: "Settings" },
  { path: "/emails", name: "emails", disableRules: [] as string[], heading: null },
  { path: "/agents", name: "agent inbox", disableRules: [] as string[], heading: null },
  { path: "/customers", name: "contact book", disableRules: [] as string[], heading: null },
  { path: "/settlements", name: "settlements", disableRules: [] as string[], heading: null },
  { path: "/drivers", name: "drivers", disableRules: [] as string[], heading: null },
  { path: "/compliance", name: "compliance", disableRules: [] as string[], heading: null },
] as const;

async function settle(page: Page, path: string) {
  await page.goto(path);
  // The authed shell brand confirms we passed auth (not bounced to /login) and
  // the shell mounted; it exists on every authed route (app-shell.tsx).
  await expect(page.getByText("Haulspan", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  // Let client queries resolve so we scan real content, not loading skeletons.
  await page.waitForLoadState("networkidle");
}

/** Populate isolated payment rows through the canonical ledger. The per-test
 * tenant teardown removes all receipts and mirrors, so no shared row is restored
 * by writing a legacy Paid flag around the canonical payment guard. */
async function populatePaymentListRows(api: APIRequestContext, orgId: string): Promise<void> {
  assertE2EAllowed();
  const rows = await db().financials.findMany({
    where: { orgId, load: { loadNumber: { in: ["L-1001", "L-1002"] } } },
    select: { id: true, grossRate: true, load: { select: { loadNumber: true } } },
  });
  const upcoming = rows.find((row) => row.load.loadNumber === "L-1001");
  const paid = rows.find((row) => row.load.loadNumber === "L-1002");
  if (!upcoming || !paid) throw new Error("[axe] deterministic payment rows missing");
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  await db().$transaction(rows.map((row) => db().financials.update({
    where: { id: row.id },
    data: { invoiceStatus: "Sent", invoiceNumber: row.id === paid.id ? "E2E-AXE-PAID" : "E2E-AXE-UPCOMING", dueDate: tomorrow },
  })));
  const receipt = await api.post("/api/payments", { data: {
    requestId: `axe-receipt-${paid.id}`, financialsId: paid.id, amount: toCSVDecimal(paid.grossRate),
    direction: "receipt", method: "ach", receivedDate: new Date().toISOString().slice(0, 10),
  } });
  expect(receipt.status(), await receipt.text()).toBe(201);
}

for (const route of ROUTES) {
  test(`${route.name} (${route.path}) has no critical/serious a11y violations`, async ({
    isolatedContext, seeded,
  }, testInfo) => {
    const page = await isolatedContext.newPage();
    if (route.path === "/billing?tab=payments") await populatePaymentListRows(isolatedContext.request, seeded.orgId);

    try {
      await settle(page, route.path);

      // A passing axe result is meaningful only if the changed list-row DOM is
      // present. This assertion prevents the empty-fixture false green that let
      // nested controls inside <summary> escape the original review.
      if (route.path === "/billing?tab=payments") {
        await expect(page.getByRole("button", { name: /Drag invoice/ })).toHaveCount(2);
      }

      // Ant sticky Table duplicates interactive headings in an internal
      // measurement row. Exercise the populated billing DOM, require Ant's AX
      // exclusion plus our computed-visibility guard, then let the full axe
      // scan below enforce (among other rules) that no hidden copy is focusable.
      if (route.path === "/billing") {
        const measureRow = page.locator(
          '[data-slot="table-container"] .ant-table-measure-row[aria-hidden="true"]'
        );
        await expect(measureRow).toHaveCount(1);
        await expect(measureRow).toHaveCSS("visibility", "hidden");
      }

      // Ant owns overflow on this generated inner body, not on the authored
      // Table component. Keep the real empty-table scroll region keyboard
      // reachable and named so this route cannot pass by rendering no rows.
      if (route.path === "/compliance") {
        const scrollRegions = page.locator(
          '[data-slot="table-container"] .ant-table-body'
        );
        // Compliance owns three tables: documents, inspections and PTI tasks.
        // Assert every generated Ant overflow owner, not an arbitrary first one.
        await expect(scrollRegions).toHaveCount(3);
        for (const scrollRegion of await scrollRegions.all()) {
          await expect(scrollRegion).toHaveAttribute("role", "region");
          await expect(scrollRegion).toHaveAttribute("tabindex", "0");
          await expect(scrollRegion).toHaveAttribute(
            "aria-label",
            "Scrollable data table"
          );
        }
      }

      // Exercise the exact consumers where a runtime sweep caught a
      // Tailwind-over-Ant cascade. Axe below owns the contrast contract; these
      // presence checks keep the scan honest without freezing intentional
      // brand-token changes to obsolete RGB values.
      if (route.path === "/drivers") {
        const active = page
          .getByTestId("driver-profile")
          .locator('[data-slot="badge"]')
          .filter({ hasText: /^Active$/ });
        const keeps = page.getByLabel(/Driver keeps \d+ percent/);
        await expect(active).toBeVisible();
        await expect(keeps).toBeVisible();
      }

      // Minimal functional assertion (not just a11y): the page's own stable
      // heading rendered, and we were not bounced anywhere else (e.g. /login on
      // an auth regression, or an error boundary swallowing the real content).
      if (route.heading) {
        await expect(
          page.getByRole("heading", { level: 1, name: route.heading }),
        ).toBeVisible();
        expect(new URL(page.url()).pathname).toBe(route.path);
      }

      let builder = new AxeBuilder({ page }).withTags([...WCAG_TAGS]);
      // Narrowly waive only the specifically-known blocking rule(s) for THIS
      // route (see ROUTES + the TODO above). Every other rule stays enforced.
      if (route.disableRules.length > 0) {
        builder = builder.disableRules([...route.disableRules]);
      }
      const results = await builder.analyze();

      // Report-but-tolerate: surface moderate/minor so they're visible in CI logs
      // and don't silently accumulate, without failing the gate on them yet.
      const tolerated = results.violations.filter(
        (v) => !BLOCKING_IMPACTS.has(v.impact ?? ""),
      );
      if (tolerated.length > 0) {
        const summary = tolerated
          .map((v) => `  [${v.impact}] ${v.id} (${v.nodes.length}×): ${v.help}`)
          .join("\n");
        console.log(
          `[axe] ${route.path} — ${tolerated.length} tolerated (moderate/minor) violation(s):\n${summary}`,
        );
      }

      const blocking = results.violations.filter((v) =>
        BLOCKING_IMPACTS.has(v.impact ?? ""),
      );

      // Attach the full blocking detail to the test report for triage, then fail
      // with a readable message rather than a bare count mismatch.
      if (blocking.length > 0) {
        await testInfo.attach("axe-blocking-violations.json", {
          body: JSON.stringify(blocking, null, 2),
          contentType: "application/json",
        });
      }
      const readable = blocking.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map((n) => n.target.join(" ")),
      }));

      expect(
        blocking,
        `Critical/serious a11y violations on ${route.path}:\n${JSON.stringify(readable, null, 2)}`,
      ).toEqual([]);
    } finally {
      await page.close();
    }
  });
}

test("kit shell mobile navigation has the intended dialog name", async ({ page }) => {
  await settle(page, "/jobs");
  await page.setViewportSize({ width: 390, height: 844 });

  await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(
    page.getByRole("dialog", {
      name: "Haulspan Command navigation",
      exact: true,
    })
  ).toBeVisible();
});

test("Payments list rows isolate disclosure, open, and drag keyboard behavior", async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  await populatePaymentListRows(isolatedContext.request, seeded.orgId);
  try {
    await settle(page, "/billing?tab=payments");

    const drag = page.getByRole("button", {
      name: "Drag invoice L-1001 for Acme Freight between payment sections",
    });
    const expand = page.getByRole("button", {
      name: /payment details for load L-1001/,
    });
    const open = page.getByRole("button", {
      name: "Open load L-1001 for Acme Freight",
    });

    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.focus();
    await page.keyboard.press("Space");
    await expect(expand).toHaveAttribute("aria-expanded", "true");

    // DOM order is the actual keyboard path. Open the Drawer by keyboard before
    // exercising dnd-kit's separate asynchronous focus-restoration lifecycle.
    await page.keyboard.press("Tab");
    await expect(open).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close panel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(open).toBeFocused();

    // Continue the real keyboard path through every expanded-row action.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Send reminder" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Void invoice" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "History" })).toBeFocused();

    // A pointer click and keyboard drag activation on the grip must leave the
    // disclosure alone. Escape cancels the keyboard drag without a state write.
    await drag.click();
    await expect(expand).toHaveAttribute("aria-expanded", "true");
    await drag.focus();
    await page.keyboard.press("Space");
    await expect(expand).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    // dnd-kit restores focus on the next animation frame after a keyboard drag
    // is cancelled. Wait for that lifecycle before starting an unrelated
    // Drawer interaction; racing two focus-restoration systems makes the test
    // send Enter during dnd-kit's pending cleanup rather than to the button.
    await expect(drag).toBeFocused();

    // Pointer opening remains independent of disclosure and drag activation.
    await open.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Close panel" }).click();
  } finally {
    await page.close();
  }
});
