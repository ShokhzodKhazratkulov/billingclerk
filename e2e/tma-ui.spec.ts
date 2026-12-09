import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  PHOTO_DELETE_ERROR,
  SIGNATURE_NAME_A,
  SIGNATURE_NAME_B,
} from "./tma-ui-api";
import {
  harnessSnapshot,
  runHarnessAction,
  setRangeValue,
} from "./tma-ui-harness";
import {
  expectTokenSizedTouchTargets,
  openWithLateTelegram,
} from "./tma-ui-page";

const SAFE_AREA_INSETS = {
  contentBottom: 7,
  contentTop: 5,
  safeBottom: 13,
  safeTop: 11,
} as const;

async function renderedSize(
  locator: Locator
): Promise<{ height: number; width: number }> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { height: rect.height, width: rect.width };
  });
}

async function applyNonzeroSafeArea(page: Page): Promise<{
  bottom: number;
  top: number;
}> {
  const root = page.locator(".tma-root");
  await root.evaluate((element, insets) => {
    element.style.setProperty(
      "--tg-safe-area-inset-top",
      `${insets.safeTop}px`
    );
    element.style.setProperty(
      "--tg-content-safe-area-inset-top",
      `${insets.contentTop}px`
    );
    element.style.setProperty(
      "--tg-safe-area-inset-bottom",
      `${insets.safeBottom}px`
    );
    element.style.setProperty(
      "--tg-content-safe-area-inset-bottom",
      `${insets.contentBottom}px`
    );
  }, SAFE_AREA_INSETS);

  return {
    bottom: SAFE_AREA_INSETS.safeBottom + SAFE_AREA_INSETS.contentBottom,
    top: SAFE_AREA_INSETS.safeTop + SAFE_AREA_INSETS.contentTop,
  };
}

async function scrollDocumentToEnd(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      })
  );
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(0);
}

async function focusWithKeyboard(
  page: Page,
  locator: Locator
): Promise<void> {
  await locator.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(locator).toBeFocused();
}

test("late Telegram boot applies dark theme, repaints on themeChanged, and renders semantic load states", async ({
  context,
  page,
}) => {
  await openWithLateTelegram(page);
  await expectTokenSizedTouchTargets(page, "loads screen");

  const root = page.locator(".tma-root");
  await expect(root).toHaveAttribute("data-tma-theme", "dark");
  const beforeTheme = await root.evaluate((element) => ({
    background: getComputedStyle(element)
      .getPropertyValue("--tma-theme-bg")
      .trim(),
    browserPrefersDark: matchMedia("(prefers-color-scheme: dark)").matches,
  }));
  expect(beforeTheme.browserPrefersDark).toBe(false);
  expect(beforeTheme.background).not.toBe("");

  const bootState = await harnessSnapshot(page);
  expect(bootState.readyCalls).toBe(1);
  expect(bootState.themeListenerCount).toBe(1);

  await context.setOffline(true);
  const offlineBanner = page
    .getByRole("status")
    .filter({ hasText: "You're offline — showing last-loaded data" });
  await expect(offlineBanner).toBeVisible();
  const offlineTheme = await offlineBanner.evaluate((element) => {
    const normalizeColor = (value: string) => {
      const probe = document.createElement("span");
      probe.style.color = value;
      document.body.append(probe);
      const normalized = getComputedStyle(probe).color;
      probe.remove();
      return normalized;
    };
    const style = getComputedStyle(element);
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      actualBackground: style.backgroundColor,
      actualBorder: style.borderBottomColor,
      actualText: style.color,
      expectedBackground: normalizeColor(
        rootStyle.getPropertyValue("--tma-portal-warning-bg")
      ),
      expectedBorder: normalizeColor(
        rootStyle.getPropertyValue("--tma-portal-warning-border")
      ),
      expectedText: normalizeColor(
        rootStyle.getPropertyValue("--tma-portal-warning-text")
      ),
      outsideTmaRoot: !document
        .querySelector(".tma-root")
        ?.contains(element),
      portalTheme: element.getAttribute("data-tma-portal-theme"),
    };
  });
  expect(offlineTheme.outsideTmaRoot).toBe(true);
  expect(offlineTheme.portalTheme).toBe("dark");
  expect(offlineTheme.actualBackground).toBe(offlineTheme.expectedBackground);
  expect(offlineTheme.actualText).toBe(offlineTheme.expectedText);
  expect(offlineTheme.actualBorder).toBe(offlineTheme.expectedBorder);
  await context.setOffline(false);
  await expect(offlineBanner).toHaveCount(0);

  await runHarnessAction(page, "setLightTheme");
  await expect(root).toHaveAttribute("data-tma-theme", "light");
  await expect
    .poll(() =>
      root.evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--tma-theme-bg").trim()
      )
    )
    .not.toBe(beforeTheme.background);

  // Card semantics on the Today agenda. Stage, urgency, money and COD are all
  // shaped in core/load-vm.ts; these assertions pin what a driver actually
  // reads rather than which utility class produced it.
  const dueToday = page.getByRole("button", { name: "Open Load BC-4001" });
  await expect(dueToday).toContainText("In transit");
  await expect(dueToday).toContainText("Due today");
  await expect(dueToday).toContainText("Atlanta, GA");
  await expect(dueToday).toContainText("Nashville, TN");
  // Driver pay renders as real money, never as a fabricated $0.00.
  await expect(dueToday).toContainText("$840.00");
  await expect(dueToday).toContainText("Run delivery inspection");

  const overdue = page.getByRole("button", { name: "Open Load BC-4002" });
  await expect(overdue).toContainText("Overdue by 2 days");

  // BC-4003 is the COD fixture: the collect-cash amount is a loud, first-class
  // element on the card, not a footnote buried in the detail screen.
  const upcoming = page.getByRole("button", { name: "Open Load BC-4003" });
  await expect(upcoming).toContainText("Assigned");
  await expect(upcoming).toContainText("Due in 3 days");
  await expect(upcoming).toContainText("Collect $1,200.00");

  // A delivered load carries no outstanding promise, so no countdown at all.
  const delivered = page.getByRole("button", { name: "Open Load BC-4004" });
  await expect(delivered).toContainText("Delivered");
  await expect(delivered).not.toContainText("Due");
  await expect(delivered).not.toContainText("Overdue");

  await page.setViewportSize({ height: 480, width: 390 });
  const safeArea = await applyNonzeroSafeArea(page);
  await scrollDocumentToEnd(page);
  const listStickyEdges = await page.evaluate(() => {
    const header = document.querySelector<HTMLElement>(".tma-header");
    const tabbar = document.querySelector<HTMLElement>(".tma-tabbar");
    if (!header || !tabbar) {
      throw new Error("TMA list sticky chrome is missing");
    }
    const headerRect = header.getBoundingClientRect();
    const tabbarRect = tabbar.getBoundingClientRect();
    return {
      headerTop: headerRect.top,
      scrollHeight: document.documentElement.scrollHeight,
      tabbarBottomGap: window.innerHeight - tabbarRect.bottom,
      viewportHeight: window.innerHeight,
    };
  });
  expect(listStickyEdges.scrollHeight).toBeGreaterThan(
    listStickyEdges.viewportHeight
  );
  expect(listStickyEdges.headerTop).toBeCloseTo(safeArea.top, 0);
  expect(listStickyEdges.tabbarBottomGap).toBeCloseTo(safeArea.bottom, 0);
});

test("native primary action leaves inspection shortcuts non-signal", async ({
  page,
}) => {
  const recorder = await openWithLateTelegram(page);
  await page
    .getByRole("button", { name: "Open load BC-4001" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Load BC-4001" })
  ).toBeVisible();
  await expectTokenSizedTouchTargets(page, "load detail screen");
  await expect
    .poll(async () => (await harnessSnapshot(page)).mainButtonText)
    .toBe("Mark delivered");
  await expect
    .poll(() => recorder.vehicleScopedLoadReads)
    .toBeGreaterThan(0);

  const inspectionStarts = page.getByRole("button", {
    name: "Start",
    exact: true,
  });
  await expect(inspectionStarts).toHaveCount(2);
  for (const start of await inspectionStarts.all()) {
    await expect(start).toHaveAttribute("data-variant", "outline");
  }

  const inPageSignalActions = await page
    .locator('.tma-root [data-slot="button"]')
    .evaluateAll((buttons) => {
      const root = document.querySelector(".tma-root");
      if (!root) throw new Error("TMA root is missing");
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--tma-button)";
      root.append(probe);
      const signalBackground = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return buttons.filter(
        (button) =>
          getComputedStyle(button).backgroundColor === signalBackground
      ).length;
    });
  expect(inPageSignalActions).toBe(0);
});

test("inspection controls preserve safe-area and focus contracts while markers honor coordinates and keys", async ({
  page,
}) => {
  const recorder = await openWithLateTelegram(page);
  page.on("dialog", (dialog) => void dialog.accept());

  await page
    .getByRole("button", { name: "Open load BC-4004" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Load BC-4004" })
  ).toBeVisible();
  await expect
    .poll(async () => (await harnessSnapshot(page)).mainButtonText)
    .toBe("Start delivery inspection");
  await expect
    .poll(() => recorder.vehicleScopedLoadReads)
    .toBeGreaterThan(0);

  const resizeBaseline = (await harnessSnapshot(page))
    .activeResizeListenerCount;
  await runHarnessAction(page, "clickMainButton");
  await expect(
    page.getByRole("heading", { name: "Delivery Inspection" })
  ).toBeVisible();
  await expectTokenSizedTouchTargets(page, "inspection screen");

  const safeArea = await applyNonzeroSafeArea(page);
  await scrollDocumentToEnd(page);
  const captureStickyEdge = await page
    .locator(".tma-inspection-header")
    .evaluate((element) => ({
      scrollHeight: document.documentElement.scrollHeight,
      top: element.getBoundingClientRect().top,
      viewportHeight: window.innerHeight,
    }));
  expect(captureStickyEdge.scrollHeight).toBeGreaterThan(
    captureStickyEdge.viewportHeight
  );
  expect(captureStickyEdge.top).toBeCloseTo(safeArea.top, 0);

  const photoDelete = page.getByRole("button", {
    name: "Delete photo",
    exact: true,
  }).first();
  await expect(photoDelete).toBeVisible();
  const photoDeleteSize = await renderedSize(photoDelete);
  expect(photoDeleteSize.width).toBeGreaterThanOrEqual(43.5);
  expect(photoDeleteSize.height).toBeGreaterThanOrEqual(43.5);
  await focusWithKeyboard(page, photoDelete);
  const photoFocusVisual = photoDelete.locator("[data-focus-visual]");
  await expect(photoFocusVisual).toHaveCount(1);
  const photoFocusRing = await photoFocusVisual.evaluate((element) => {
    const normalizeColor = (value: string) => {
      const probe = document.createElement("span");
      probe.style.color = value;
      document.body.append(probe);
      const normalized = getComputedStyle(probe).color;
      probe.remove();
      return normalized;
    };
    return {
      black: normalizeColor("black"),
      boxShadow: getComputedStyle(element).boxShadow,
      focusVisible: element.parentElement?.matches(":focus-visible") ?? false,
      white: normalizeColor("white"),
    };
  });
  expect(photoFocusRing.focusVisible).toBe(true);
  expect(photoFocusRing.boxShadow).not.toBe("none");
  expect(photoFocusRing.boxShadow).toContain(photoFocusRing.white);
  expect(photoFocusRing.boxShadow).toContain(photoFocusRing.black);
  await photoDelete.click();
  await expect
    .poll(() => recorder.photoDeleteAttempts)
    .toBe(1);

  const toast = page
    .locator(".tma-root [role='alert']")
    .filter({ hasText: PHOTO_DELETE_ERROR })
    .first();
  await expect(toast).toBeVisible();
  const toastTheme = await toast.evaluate((element) => {
    const tmaRoot = document.querySelector(".tma-root");
    const parseRgb = (value: string) => {
      const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
      if (!channels || channels.length !== 3) throw new Error(`Invalid color: ${value}`);
      return channels.map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      });
    };
    const toastStyle = getComputedStyle(element);
    const background = parseRgb(toastStyle.backgroundColor);
    const foreground = parseRgb(toastStyle.color);
    const luminance = (rgb: number[]) =>
      0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    const backgroundLuminance = luminance(background);
    const foregroundLuminance = luminance(foreground);
    return {
      actualBackground: toastStyle.backgroundColor,
      actualText: toastStyle.color,
      contrast:
        (Math.max(backgroundLuminance, foregroundLuminance) + 0.05) /
        (Math.min(backgroundLuminance, foregroundLuminance) + 0.05),
      insideTmaRoot: tmaRoot?.contains(element) === true,
    };
  });
  expect(toastTheme.insideTmaRoot).toBe(true);
  expect(toastTheme.actualBackground).not.toBe("rgba(0, 0, 0, 0)");
  expect(toastTheme.actualText).not.toBe(toastTheme.actualBackground);
  expect(toastTheme.contrast).toBeGreaterThanOrEqual(4.5);

  const signSection = page
    .getByRole("heading", { name: "Sign & complete" })
    .locator("xpath=..");
  const signPartyName = signSection.getByLabel("Consignee name", {
    exact: true,
  });
  await signPartyName.fill(SIGNATURE_NAME_A);
  const typedSignatureSummary = signSection.getByText(
    "Use typed signature instead",
    { exact: true }
  );
  await typedSignatureSummary.press("Enter");
  const typedSignature = signSection.getByLabel("Typed signature", {
    exact: true,
  });
  await expect(typedSignature).toBeVisible();
  await expect(typedSignature).toHaveValue(SIGNATURE_NAME_A);
  await typedSignature.press("Tab");
  const applyTypedSignature = signSection.getByRole("button", {
    name: "Apply typed signature",
  });
  await expect(applyTypedSignature).toBeFocused();
  await applyTypedSignature.press("Enter");

  const clearSignature = signSection.getByRole("button", {
    name: "Clear",
    exact: true,
  });
  await expect(clearSignature).toBeVisible();
  const clearSize = await renderedSize(clearSignature);
  expect(clearSize.width).toBeGreaterThanOrEqual(43.5);
  expect(clearSize.height).toBeGreaterThanOrEqual(43.5);
  await focusWithKeyboard(page, clearSignature);
  const clearFocusRing = await clearSignature.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      boxShadow: style.boxShadow,
      dark: style.borderTopColor,
      focusVisible: element.matches(":focus-visible"),
    };
  });
  expect(clearFocusRing.focusVisible).toBe(true);
  expect(clearFocusRing.boxShadow).not.toBe("none");
  expect(clearFocusRing.dark).not.toBe("rgba(0, 0, 0, 0)");
  expect(clearFocusRing.boxShadow).toContain(clearFocusRing.dark);

  const submitInspection = signSection.getByRole("button", {
    name: "Sign delivery inspection",
  });
  await expect(submitInspection).toBeEnabled();
  await signPartyName.fill(SIGNATURE_NAME_B);
  await expect(typedSignature).toHaveValue(SIGNATURE_NAME_B);
  await expect(clearSignature).toHaveCount(0);
  await expect(submitInspection).toBeDisabled();
  await expect(signSection).toContainText("consignee signature");

  await typedSignature.focus();
  await typedSignature.press("Tab");
  await expect(applyTypedSignature).toBeFocused();
  await applyTypedSignature.press("Enter");
  await expect(submitInspection).toBeEnabled();

  // SignaturePad also uses ResizeObserver, so remove it only after initial
  // mount, then switch to a differently sized frame to exercise FrameCanvas's
  // no-observer layout-effect branch without remounting unrelated controls.
  await runHarnessAction(page, "disableResizeObserver");
  const frontView = page.getByRole("button", {
    name: "Front",
    exact: true,
  });
  await frontView.click();
  await expect(frontView).toHaveAttribute("aria-pressed", "true");
  expect((await harnessSnapshot(page)).resizeObserverMissing).toBe(true);
  await expect
    .poll(async () => (await harnessSnapshot(page)).activeResizeListenerCount)
    .toBeGreaterThan(resizeBaseline);

  const firstMarker = page.getByRole("button", {
    name: "Delete delivery damage marker 1",
  });
  await expect(firstMarker).toBeVisible();

  // Measure the circle that actually participates in SVG hit-testing. The
  // sibling focus halos are decorative and explicitly pointer-events:none.
  const hitTarget = firstMarker
    .locator('circle[fill="transparent"][pointer-events="all"]')
    .first();
  await expect(hitTarget).toHaveCount(1);
  const hitArea = await hitTarget.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      display: style.display,
      height: rect.height,
      pointerEvents: style.pointerEvents,
      visibility: style.visibility,
      width: rect.width,
    };
  });
  expect(hitArea.display).not.toBe("none");
  expect(hitArea.visibility).toBe("visible");
  expect(hitArea.pointerEvents).toBe("all");
  expect(hitArea.width).toBeGreaterThanOrEqual(43.5);
  expect(hitArea.height).toBeGreaterThanOrEqual(43.5);

  await firstMarker.focus();
  await firstMarker.press("a");
  expect(recorder.deletedDamageIds).toEqual([]);
  await firstMarker.press("Enter");
  await expect
    .poll(() => [...recorder.deletedDamageIds])
    .toEqual(["damage-1"]);

  const secondMarker = page.getByRole("button", {
    name: "Delete delivery damage marker 2",
  });
  await secondMarker.focus();
  await secondMarker.press("Space");
  await expect
    .poll(() => [...recorder.deletedDamageIds])
    .toEqual(["damage-1", "damage-2"]);

  await page
    .getByRole("button", { name: "Position damage marker on Front" })
    .click();
  const horizontal = page.getByLabel("Horizontal position");
  const vertical = page.getByLabel("Vertical position");
  await setRangeValue(horizontal, 25);
  await setRangeValue(vertical, 75);
  await expect(horizontal).toHaveAttribute("aria-valuetext", "25% from left");
  await expect(vertical).toHaveAttribute("aria-valuetext", "75% from top");
  await page.getByRole("button", { name: "Place", exact: true }).click();

  await expect
    .poll(() => recorder.placedDamageRequests.length)
    .toBe(1);
  expect(recorder.placedDamageRequests[0]).toEqual(
    expect.objectContaining({
      token: "inspection-token",
      code: "S",
      view: "front",
      x: 0.25,
      y: 0.75,
    })
  );

  // Signing is terminal in production. Exercise every damage mutation first,
  // then make the mock flip to `done` and prove the active flow unmounts.
  await submitInspection.click();
  await expect.poll(() => recorder.signRequests.length).toBe(1);
  expect(recorder.signRequests[0]).toEqual({
    driverSignatureBytes: null,
    driverSignatureType: null,
    partyName: SIGNATURE_NAME_B,
    partySignatureBytes: expect.any(Number),
    partySignatureType: "image/png",
    phase: "Delivery",
    token: "inspection-token",
  });
  expect(recorder.signRequests[0].partySignatureBytes).toBeGreaterThan(0);
  await expect(
    page.getByRole("heading", { name: "Inspection complete ✓" })
  ).toBeVisible();
  await expectTokenSizedTouchTargets(page, "inspection completion screen");
  await expect(
    page.getByRole("button", {
      name: "Position damage marker on Front",
    })
  ).toHaveCount(0);
  await expect
    .poll(async () => (await harnessSnapshot(page)).activeResizeListenerCount)
    .toBe(resizeBaseline);

  await runHarnessAction(page, "clickBackButton");
  await expect(
    page.getByRole("heading", { name: "Load BC-4004" })
  ).toBeVisible();
  await expect
    .poll(async () => (await harnessSnapshot(page)).activeResizeListenerCount)
    .toBe(resizeBaseline);
});
