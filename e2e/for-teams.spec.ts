import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./helpers/a11y.ts";

// The submit outcomes are stubbed at the network edge: the real mailer needs an SMTP server (Mailpit).
// Handler behaviour is covered by tests/integration/pilot-request.test.ts.
async function stub(page: Page, status: number, body: object) {
  await page.route("**/api/pilot-request", (r) =>
    r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }),
  );
}
async function fill(page: Page) {
  await page.getByLabel("Work email").fill("buyer\x40example.test");
  await page.getByLabel("Company name").fill("Acme");
  await page.getByLabel("Move you want to train for").selectOption("other");
}

test("for-teams renders, no third-party requests, no cookies, axe clean (desktop)", async ({
  page,
  context,
}) => {
  const hosts = new Set<string>();
  page.on("request", (r) => hosts.add(new URL(r.url()).host));
  await page.goto("/for-teams");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "How it works" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What a pilot includes" })).toBeVisible();
  await expectNoA11yViolations(page);
  expect([...hosts].every((h) => h === new URL(page.url()).host)).toBe(true);
  expect(await context.cookies()).toEqual([]);
});

test("renders on mobile without horizontal scroll", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/for-teams");
  await expect(page.getByRole("button", { name: "Request a pilot" })).toBeVisible();
  const overflow = await page.locator("html").evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(overflow).toBe(false);
});

test("validation errors show, then keyboard-only completion shows success", async ({ page }) => {
  await stub(page, 200, { ok: true });
  await page.goto("/for-teams");
  await page.getByRole("button", { name: "Request a pilot" }).click();
  await expect(page.getByText("Enter a work email address")).toBeVisible();
  await expect(page.getByText("Enter your company name")).toBeVisible();
  await page.getByLabel("Work email").focus();
  await page.keyboard.type("buyer\x40example.test");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Acme");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Other"); // type-ahead picks "Other"; ArrowDown opens the popup instead on macOS Chromium
  await page.keyboard.press("Tab"); // note
  await page.keyboard.press("Tab"); // honeypot is skipped, lands on the button
  await expect(page.getByRole("button", { name: "Request a pilot" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Request sent");
});

test("rate-limited and error states", async ({ page }) => {
  await page.goto("/for-teams");
  await stub(page, 429, { error: "rate_limited" });
  await fill(page);
  await page.getByRole("button", { name: "Request a pilot" }).click();
  await expect(page.getByRole("form", { name: "Request a pilot" }).getByRole("alert")).toContainText("Too many requests");
  await page.unroute("**/api/pilot-request");
  await stub(page, 503, { error: "unavailable" });
  await page.getByRole("button", { name: "Request a pilot" }).click();
  await expect(page.getByRole("form", { name: "Request a pilot" }).getByRole("alert")).toContainText("Something went wrong");
});

test("footer links to for-teams", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "For teams" }).click();
  await expect(page).toHaveURL(/\/for-teams$/);
});
