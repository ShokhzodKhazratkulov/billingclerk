import { expect, test } from "@playwright/test";
import { openWithLateTelegram } from "./tma-ui-page";

test("reduced-motion preference disables every decorative TMA animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWithLateTelegram(page);

  const animationNames = await page.locator(".tma-root").evaluate((root) => {
    const classes = ["tma-animate-in", "animate-spin", "animate-pulse"];
    return classes.map((className) => {
      const probe = document.createElement("span");
      probe.className = className;
      root.append(probe);
      const animationName = getComputedStyle(probe).animationName;
      probe.remove();
      return { animationName, className };
    });
  });

  expect(animationNames).toEqual([
    { animationName: "none", className: "tma-animate-in" },
    { animationName: "none", className: "animate-spin" },
    { animationName: "none", className: "animate-pulse" },
  ]);
});
