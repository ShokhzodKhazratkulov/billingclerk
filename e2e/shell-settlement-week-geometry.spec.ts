/**
 * Browser geometry regressions for the authenticated shell and the three
 * consumer layouts that source/SSR tests cannot prove. Each overflow fixture
 * is added only to the rendered test DOM; this spec never writes application
 * data or calls a mutation endpoint.
 */
import { expect, test, type Page } from "@playwright/test";
import { hydratedLoadSearch } from "./helpers/hydrated-load-search";

const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const EDGE_TOLERANCE_PX = 2;

async function gotoAuthenticated(page: Page, path: string): Promise<void> {
  await page.setViewportSize(DESKTOP_VIEWPORT);
  await page.goto(path);
  await expect(page.locator("header.ant-layout-header")).toBeVisible({
    timeout: 30_000,
  });
}

/** Give page-level sticky elements a deterministic scroll runway without
 * seeding rows or changing the application's persisted state. */
async function forcePageScroll(page: Page): Promise<void> {
  // Billing can render a temporary collection-loading message before its
  // workspace. Its last child is the stable page that owns the toolbar.
  const pageRoot = page.locator("#main-content > :last-child");
  await expect(pageRoot).toBeVisible();
  await pageRoot.evaluate((root) => {
    if (root.querySelector("[data-e2e-page-scroll-spacer]")) return;
    const spacer = document.createElement("div");
    spacer.dataset.e2ePageScrollSpacer = "true";
    spacer.setAttribute("aria-hidden", "true");
    spacer.style.height = "1600px";
    spacer.style.pointerEvents = "none";
    root.append(spacer);
  });
  await page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    );
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
}

test.describe("authenticated shell geometry regressions", () => {
  test("top bar sticks, rail toggle sits beside Search, and nav geometry reaches final pixels", async ({
    page,
  }) => {
    await gotoAuthenticated(page, "/settlements");

    const header = page.locator("header.ant-layout-header");
    const expand = header.getByRole("button", { name: "Expand sidebar" });
    if (await expand.isVisible()) await expand.click();

    const collapse = header.getByRole("button", { name: "Collapse sidebar" });
    const search = header.getByRole("button", { name: "Open command palette" });
    await expect(collapse).toBeVisible();
    await expect(search).toBeVisible();

    const [toggleBox, searchBox] = await Promise.all([
      collapse.boundingBox(),
      search.boundingBox(),
    ]);
    if (!toggleBox || !searchBox) {
      throw new Error("desktop rail toggle or command Search has no rendered box");
    }
    const toggleToSearchGap = searchBox.x - (toggleBox.x + toggleBox.width);
    const toggleCenter = toggleBox.y + toggleBox.height / 2;
    const searchCenter = searchBox.y + searchBox.height / 2;
    expect(toggleToSearchGap).toBeGreaterThanOrEqual(11);
    expect(toggleToSearchGap).toBeLessThanOrEqual(13);
    expect(Math.abs(toggleCenter - searchCenter)).toBeLessThanOrEqual(1);

    // Exercise both render branches after moving the control out of the rail.
    await collapse.click();
    await expect(header.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
    await header.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(header.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();

    const primaryNav = page
      .locator("aside.ant-layout-sider")
      .getByRole("navigation", { name: "Primary" });
    const dashboardLink = primaryNav.locator('a[href="/"]').filter({
      hasText: "Dashboard",
    });
    const dashboardItem = dashboardLink.locator("xpath=ancestor::*[@role='menuitem'][1]");
    const icon = dashboardItem.locator(".ant-menu-item-icon");
    const svg = icon.locator('svg[data-haulspan-icon="SquaresFour"]');
    const label = dashboardLink.locator("span.truncate");
    await expect(dashboardItem).toBeVisible();
    await expect(icon).toHaveCount(1);
    await expect(svg).toHaveCount(1);

    const [iconBox, svgBox, labelBox] = await Promise.all([
      icon.boundingBox(),
      svg.boundingBox(),
      label.boundingBox(),
    ]);
    if (!iconBox || !svgBox || !labelBox) {
      throw new Error("Dashboard icon or label has no rendered box");
    }
    expect(iconBox.width).toBeCloseTo(24, 0);
    expect(iconBox.height).toBeCloseTo(24, 0);
    expect(svgBox.width).toBeCloseTo(24, 0);
    expect(svgBox.height).toBeCloseTo(24, 0);
    expect(labelBox.x - (iconBox.x + iconBox.width)).toBeCloseTo(12, 0);

    const authoredHeaderStyle = await header.evaluate((element) => {
      const style = getComputedStyle(element);
      return { position: style.position, top: style.top };
    });
    expect(authoredHeaderStyle).toEqual({ position: "sticky", top: "0px" });

    await forcePageScroll(page);
    const stickyHeader = await header.evaluate((element) => ({
      pageScrollY: window.scrollY,
      top: element.getBoundingClientRect().top,
    }));
    expect(stickyHeader.pageScrollY).toBeGreaterThan(200);
    expect(Math.abs(stickyHeader.top)).toBeLessThanOrEqual(EDGE_TOLERANCE_PX);
  });

  test("settlement period fields fill their columns and expose the real required controls", async ({
    page,
  }) => {
    await gotoAuthenticated(page, "/settlements");
    await page.getByRole("button", { name: "Create settlement", exact: true }).click();
    const workspace = page.getByRole("dialog", { name: "Create settlement", exact: true });
    await expect(workspace).toBeVisible();

    const fields = [
      { id: "settlement-period-start", name: "Period start" },
      { id: "settlement-period-end", name: "Period end" },
    ] as const;

    for (const field of fields) {
      const label = workspace.locator(`label[for="${field.id}"]`);
      await expect(label).toBeVisible({ timeout: 30_000 });
      await expect(workspace.locator(`#${field.id}`)).toHaveCount(1);

      const geometry = await label.evaluate((node) => {
        const htmlLabel = node as HTMLLabelElement;
        const control = htmlLabel.control;
        const group = htmlLabel.parentElement;
        const picker = control?.closest<HTMLElement>(".ant-picker");
        if (!control || !group || !picker) {
          throw new Error("settlement label is not connected to an Ant picker input");
        }
        const groupRect = group.getBoundingClientRect();
        const pickerRect = picker.getBoundingClientRect();
        return {
          ariaLabel: control.getAttribute("aria-label"),
          ariaRequired: control.getAttribute("aria-required"),
          clearControls: picker.querySelectorAll(".ant-picker-clear").length,
          controlId: control.id,
          groupWidth: groupRect.width,
          labelFor: htmlLabel.htmlFor,
          pickerWidth: pickerRect.width,
        };
      });

      expect(geometry.controlId).toBe(field.id);
      expect(geometry.labelFor).toBe(field.id);
      expect(geometry.ariaLabel).toBe(field.name);
      expect(geometry.ariaRequired).toBe("true");
      expect(geometry.clearControls).toBe(0);
      expect(geometry.pickerWidth).toBeGreaterThan(250);
      expect(Math.abs(geometry.pickerWidth - geometry.groupWidth)).toBeLessThanOrEqual(1);
    }
  });

  for (const route of [
    { name: "Billing", path: "/billing" },
    { name: "Dispatch", path: "/dispatch?mode=table" },
  ] as const) {
    test(`${route.name} toolbar stacks below the real AppShell Header`, async ({
      page,
    }) => {
      await gotoAuthenticated(page, route.path);
      const search = await hydratedLoadSearch(page);
      const toolbar = search.locator("xpath=ancestor::nav[1]");
      await expect(toolbar).toHaveCount(1);

      await forcePageScroll(page);
      const geometry = await toolbar.evaluate((element) => {
        const header = document.querySelector<HTMLElement>("header.ant-layout-header");
        if (!header) throw new Error("AppShell Header is missing");
        const headerRect = header.getBoundingClientRect();
        const toolbarRect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          headerBottom: headerRect.bottom,
          headerTop: headerRect.top,
          position: style.position,
          topOffset: Number.parseFloat(style.top),
          toolbarTop: toolbarRect.top,
        };
      });

      expect(geometry.position).toBe("sticky");
      expect(Math.abs(geometry.headerTop)).toBeLessThanOrEqual(EDGE_TOLERANCE_PX);
      expect(geometry.topOffset).toBeCloseTo(geometry.headerBottom, 0);
      expect(geometry.toolbarTop).toBeGreaterThanOrEqual(
        geometry.headerBottom - EDGE_TOLERANCE_PX
      );
      expect(geometry.toolbarTop - geometry.headerBottom).toBeLessThanOrEqual(
        EDGE_TOLERANCE_PX
      );
    });
  }

  test("Dispatch Week owns two-axis overflow and keeps every header intersection pinned", async ({
    page,
  }) => {
    const anchorDay = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    await gotoAuthenticated(page, `/dispatch?mode=week&week=${anchorDay}`);

    const board = page.getByRole("region", { name: "Dispatch week board" });
    await expect(board).toBeVisible({ timeout: 30_000 });
    await board.evaluate((element) => {
      const grid = element.firstElementChild;
      if (!(grid instanceof HTMLElement)) throw new Error("Week grid is missing");
      if (!grid.querySelector("[data-e2e-week-scroll-spacer]")) {
        const spacer = document.createElement("div");
        spacer.dataset.e2eWeekScrollSpacer = "true";
        spacer.setAttribute("aria-hidden", "true");
        spacer.style.gridColumn = "1 / -1";
        spacer.style.height = "1200px";
        spacer.style.pointerEvents = "none";
        grid.append(spacer);
      }
      if (grid.scrollWidth <= element.clientWidth) {
        grid.style.minWidth = `${element.clientWidth + 800}px`;
      }
    });

    await expect
      .poll(() =>
        board.evaluate(
          (element) =>
            element.scrollHeight > element.clientHeight &&
            element.scrollWidth > element.clientWidth
        )
      )
      .toBe(true);

    const geometry = await board.evaluate(async (element) => {
      const grid = element.firstElementChild;
      if (!(grid instanceof HTMLElement)) throw new Error("Week grid is missing");
      const cells = Array.from(grid.children).filter(
        (child): child is HTMLElement => child instanceof HTMLElement
      );
      const headers = cells.slice(0, 9);
      if (headers.length !== 9) throw new Error("Week header row is incomplete");

      element.scrollTop = Math.min(500, element.scrollHeight - element.clientHeight);
      element.scrollLeft = Math.min(500, element.scrollWidth - element.clientWidth);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );

      const boardRect = element.getBoundingClientRect();
      const styles = headers.map((header) => {
        const style = getComputedStyle(header);
        const rect = header.getBoundingClientRect();
        return {
          left: style.left,
          position: style.position,
          rectLeft: rect.left,
          rectTop: rect.top,
          text: header.textContent?.trim() ?? "",
          top: style.top,
        };
      });
      const boardStyle = getComputedStyle(element);
      return {
        boardLeft: boardRect.left,
        boardTop: boardRect.top,
        clientHeight: element.clientHeight,
        clientWidth: element.clientWidth,
        maxHeight: Number.parseFloat(boardStyle.maxHeight),
        overflowX: boardStyle.overflowX,
        overflowY: boardStyle.overflowY,
        scrollHeight: element.scrollHeight,
        scrollLeft: element.scrollLeft,
        scrollTop: element.scrollTop,
        scrollWidth: element.scrollWidth,
        styles,
        viewportHeight: window.innerHeight,
      };
    });

    expect(geometry.overflowX).toBe("auto");
    expect(geometry.overflowY).toBe("auto");
    expect(geometry.clientHeight).toBeLessThanOrEqual(
      geometry.viewportHeight * 0.65 + EDGE_TOLERANCE_PX
    );
    expect(geometry.maxHeight).toBeCloseTo(geometry.viewportHeight * 0.65, 0);
    expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight);
    expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
    expect(geometry.scrollTop).toBeGreaterThan(0);
    expect(geometry.scrollLeft).toBeGreaterThan(0);

    const [driver, ...topHeaders] = geometry.styles;
    expect(driver.text).toContain("Driver");
    expect(driver.position).toBe("sticky");
    expect(driver.top).toBe("0px");
    expect(driver.left).toBe("0px");
    expect(Math.abs(driver.rectTop - geometry.boardTop)).toBeLessThanOrEqual(
      EDGE_TOLERANCE_PX
    );
    expect(Math.abs(driver.rectLeft - geometry.boardLeft)).toBeLessThanOrEqual(
      EDGE_TOLERANCE_PX
    );

    expect(topHeaders).toHaveLength(8);
    expect(topHeaders.at(-1)?.text).toContain("Weekly totals");
    for (const header of topHeaders) {
      expect(header.position).toBe("sticky");
      expect(header.top).toBe("0px");
      expect(Math.abs(header.rectTop - geometry.boardTop)).toBeLessThanOrEqual(
        EDGE_TOLERANCE_PX
      );
    }
  });
});
