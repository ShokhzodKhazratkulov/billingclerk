import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

const ACCOUNT_EMAIL = "jkxlogistics@gmail.com";

interface Rgb {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface ContrastSample {
  color: string;
  backgroundColor: string;
  effectiveBackground: string;
  ratio: number;
}

async function fulfillGmailFixture(route: Route): Promise<void> {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const json = (body: unknown) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  if (pathname === "/api/gmail/connections") {
    await json({
      configured: true,
      connections: [
        {
          id: "email-contrast-connection",
          emailAddress: ACCOUNT_EMAIL,
          status: "Active",
          scopes: ["https://www.googleapis.com/auth/gmail.modify"],
          signatureEnabled: false,
          signatureOnNew: false,
          signatureOnReply: false,
          sendConfirmationMode: "Never",
          replyCcMode: "Never",
          lastSyncAt: "2026-08-13T12:00:00.000Z",
          lastErrorCode: null,
          lastErrorAt: null,
          failedClassificationCount: 0,
          connectedAt: "2026-08-13T12:00:00.000Z",
          accessMode: "Everyone",
          canView: true,
          canSend: true,
          canManage: true,
        },
      ],
    });
    return;
  }

  if (pathname === "/api/gmail/labels") {
    await json([
      {
        id: "INBOX",
        name: "INBOX",
        type: "system",
        messagesTotal: 1,
        messagesUnread: 1,
      },
      {
        id: "BillingClerk/AI Review",
        name: "BillingClerk/AI Review",
        type: "user",
        messagesTotal: 1,
        messagesUnread: 1,
      },
    ]);
    return;
  }

  if (pathname === "/api/gmail/threads") {
    await json({
      threads: [
        {
          id: "email-contrast-thread",
          subject: "E2E rate confirmation",
          from: "Broker Operations <broker@example.com>",
          snippet: "Please review the attached rate confirmation.",
          date: "2026-08-13T12:00:00.000Z",
          labelIds: ["INBOX", "BillingClerk/AI Review"],
          messageCount: 1,
          unread: true,
          category: "ai-review",
        },
      ],
      nextPageToken: null,
      resultSizeEstimate: 1,
      failedThreadCount: 0,
    });
    return;
  }

  if (pathname === "/api/gmail/threads/email-contrast-thread") {
    await json({
      id: "email-contrast-thread",
      truncated: false,
      omittedMessageCount: 0,
      messages: [
        {
          id: "email-contrast-message",
          threadId: "email-contrast-thread",
          from: "Broker Operations <broker@example.com>",
          replyTo: null,
          to: ACCOUNT_EMAIL,
          cc: "",
          subject: "E2E rate confirmation",
          date: "2026-08-13T12:00:00.000Z",
          messageId: "<email-contrast-message@example.com>",
          references: null,
          bodyText: "Please review the attached rate confirmation.",
          bodyHtml: null,
          labelIds: ["INBOX", "BillingClerk/AI Review"],
          attachments: [],
          readBy: [],
        },
      ],
    });
    return;
  }

  if (pathname === "/api/gmail/ai") {
    await json({
      action: "thread-assist",
      result: {
        summary: "A broker sent a rate confirmation for review.",
        keyPoints: [],
        actionItems: [],
        suggestions: [],
      },
    });
    return;
  }

  if (pathname === "/api/gmail/threads/viewed") {
    await json({ recorded: 1, markedRead: true });
    return;
  }

  await route.continue();
}

async function sampleContrast(locator: Locator): Promise<ContrastSample> {
  return locator.evaluate((element) => {
    const parse = (value: string): Rgb => {
      const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
      return {
        r: channels[0] ?? 0,
        g: channels[1] ?? 0,
        b: channels[2] ?? 0,
        a: channels[3] ?? 1,
      };
    };
    const composite = (front: Rgb, back: Rgb): Rgb => {
      const alpha = front.a + back.a * (1 - front.a);
      if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: (front.r * front.a + back.r * back.a * (1 - front.a)) / alpha,
        g: (front.g * front.a + back.g * back.a * (1 - front.a)) / alpha,
        b: (front.b * front.a + back.b * back.a * (1 - front.a)) / alpha,
        a: alpha,
      };
    };
    const luminance = ({ r, g, b }: Rgb): number => {
      const linear = [r, g, b].map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045
          ? normalized / 12.92
          : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
    };

    const style = getComputedStyle(element);
    let effectiveBackground = parse(style.backgroundColor);
    let ancestor = element.parentElement;
    while (effectiveBackground.a < 1 && ancestor) {
      effectiveBackground = composite(
        effectiveBackground,
        parse(getComputedStyle(ancestor).backgroundColor)
      );
      ancestor = ancestor.parentElement;
    }
    effectiveBackground = composite(
      effectiveBackground,
      parse(getComputedStyle(document.documentElement).backgroundColor)
    );
    const foreground = composite(parse(style.color), effectiveBackground);
    const lighter = Math.max(luminance(foreground), luminance(effectiveBackground));
    const darker = Math.min(luminance(foreground), luminance(effectiveBackground));

    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      effectiveBackground: `rgb(${Math.round(effectiveBackground.r)}, ${Math.round(effectiveBackground.g)}, ${Math.round(effectiveBackground.b)})`,
      ratio: (lighter + 0.05) / (darker + 0.05),
    };
  });
}

async function assertVisibleLabelContrast(
  locator: Locator
): Promise<ContrastSample> {
  await expect(locator).toBeVisible();
  const sample = await sampleContrast(locator);
  expect(sample.backgroundColor).not.toBe("rgb(0, 0, 0)");
  expect(sample.ratio, JSON.stringify(sample)).toBeGreaterThanOrEqual(4.5);
  return sample;
}

async function chooseTheme(page: Page, theme: "Light" | "Dark"): Promise<void> {
  // Theme-toggle interaction has its own E2E. This contrast guard controls the
  // exact `.dark` boundary consumed by the generated Ant override sheet so a
  // transient account-menu overlay cannot hide the pixels under test.
  await page.evaluate((nextTheme) => {
    const dark = nextTheme === "Dark";
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    window.localStorage.setItem("theme", dark ? "dark" : "light");
  }, theme);
  if (theme === "Dark") {
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  } else {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  }
  // Ant transitions foreground/background values when the class flips. Sample
  // settled pixels, not a halfway interpolation that users cannot read as a
  // stable state and that varies with assertion order.
  await page.waitForTimeout(400);
}

test("Email account and AI labels remain readable in light and dark themes", async ({
  page,
}) => {
  await page.route("**/api/gmail/**", fulfillGmailFixture);
  await page.goto("/emails");
  await expect(page.getByText("Haulspan", { exact: true })).toBeVisible();
  await expect(page.getByText(ACCOUNT_EMAIL, { exact: true }).first()).toBeVisible();

  const accountLabel = page.locator(".ant-tag", { hasText: ACCOUNT_EMAIL });
  const categoryLabel = page.locator(".ant-tag", { hasText: "AI Review" });
  await categoryLabel.click();
  await expect(page.getByRole("heading", { name: "E2E rate confirmation" })).toBeVisible();
  const contextLabel = page.locator(".ant-tag", { hasText: "Context-aware" });
  const samplesByTheme = new Map<"Light" | "Dark", ContrastSample>();

  for (const theme of ["Light", "Dark"] as const) {
    await chooseTheme(page, theme);
    const samples = await Promise.all(
      [accountLabel, categoryLabel, contextLabel].map((label) =>
        assertVisibleLabelContrast(label)
      )
    );
    const baseline = samples[0]!;
    for (const sample of samples.slice(1)) {
      expect(sample).toMatchObject({
        color: baseline.color,
        backgroundColor: baseline.backgroundColor,
        effectiveBackground: baseline.effectiveBackground,
      });
    }
    samplesByTheme.set(theme, baseline);
  }

  // The contract is semantic consistency and readable rendered pixels, not
  // Ant's old default palette. Still prove that the theme switch changes the
  // visible treatment so an accidentally inert dark-mode sheet cannot pass.
  expect(samplesByTheme.get("Dark")?.color).not.toBe(
    samplesByTheme.get("Light")?.color
  );
  expect(samplesByTheme.get("Dark")?.effectiveBackground).not.toBe(
    samplesByTheme.get("Light")?.effectiveBackground
  );

  await chooseTheme(page, "Light");
});
