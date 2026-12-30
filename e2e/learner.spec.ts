// T-157: learner flows against two seeded tenants (Alpha, Bravo) plus an empty one. See e2e/helpers/learner-world.ts.
// Sign-in uses the real emailed-link verify page with a login token row (no SMTP needed); other tests start from a
// real session row. Axe runs on every learner page and state at desktop and 360px.
import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./helpers/a11y.ts";
import {
  ORG,
  SLUG,
  clearAuthLimits,
  closeWorld,
  dbProgress,
  issueLoginToken,
  issueSession,
  resetProgress,
  seedLearnerWorld,
  type Who,
} from "./helpers/learner-world.ts";

// Needs the local seeded database and the dev server wired by playwright.config.ts; not runnable against a deployed BASE_URL.
test.skip(!!process.env.BASE_URL, "learner e2e seeds the local database");

test.beforeAll(async () => {
  await seedLearnerWorld();
});
test.beforeEach(async () => {
  await resetProgress();
  await clearAuthLimits();
});
test.afterAll(async () => {
  await closeWorld();
});

async function signedIn(page: Page, who: Who, cookieSlug?: string) {
  await page.context().addCookies([await issueSession(who, cookieSlug)]);
}

async function axeBoth(page: Page, label: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await expectNoA11yViolations(page, { label: `${label} desktop` });
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoA11yViolations(page, { label: `${label} 360px` });
}

// Denied learner pages stream through the route's loading.tsx boundary, so the HTTP status is already 200 when the
// guard answers notFound() (see T-157 Findings). What the visitor gets is the framework not-found page, which is what
// we assert, in addition to accepting a real 403/404 status should the pages ever stop streaming.
async function expectDenied(page: Page, path: string, hidden: string[] = []) {
  const res = await page.goto(path);
  const status = res?.status() ?? 0;
  if (![403, 404].includes(status)) {
    await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
  }
  const html = await page.content();
  for (const h of hidden) expect(html, `${path} leaks ${h}`).not.toContain(h);
}

const NOT_FOUND = "We can't find that page"; // T-163 branded not-found heading
const A = `/t/${SLUG.alpha}`;
const PAIR = `${A}/paths/dev/ml-dev`;

// Here the redemption is the real POST route the confirm page calls; the page itself is driven in a later test.
test("member signs in with the emailed-link token, lands on home, token is single use, signs out", async ({
  page,
  baseURL,
}) => {
  const token = await issueLoginToken("ada");
  const redeem = (t: string) =>
    page.request.post(`${A}/auth/verify`, { data: { token: t }, headers: { origin: baseURL! } });
  const ok = await redeem(token);
  expect(ok.status()).toBe(200);
  expect(await ok.text()).not.toContain("ada");
  const cookie = (await page.context().cookies()).find((c) => c.name === `laf-${SLUG.alpha}`);
  expect(cookie?.httpOnly).toBe(true);

  await page.goto(A);
  await expect(page.getByRole("heading", { level: 1, name: "Your learning paths" })).toBeVisible();

  expect((await redeem(token)).status()).toBe(400); // single use
  expect((await redeem("x".repeat(43))).status()).toBe(400); // unknown token

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(new RegExp(`${A}/login$`));
  await page.goto(A);
  await expect(page).toHaveURL(new RegExp(`${A}/login$`));
});

test("home lists assigned paths with own progress, no admin link, axe clean", async ({ page }) => {
  await signedIn(page, "ada");
  await page.goto(A);
  await expect(page.getByRole("heading", { level: 1, name: "Your learning paths" })).toBeVisible();
  await expect(page.getByText(`at ${ORG.alpha}`)).toBeVisible();
  const cards = page.getByRole("listitem").filter({ hasText: "topics done" });
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: "Developer to ML developer" })).toContainText(
    "1 of 3 topics done",
  );
  await expect(cards.filter({ hasText: "Developer two to ML developer" })).toContainText(
    "0 of 2 topics done",
  );
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await expect(page.getByText(ORG.bravo)).toHaveCount(0);
  await axeBoth(page, "home");
});

test("path detail: mark done and undo persist across reload, axe clean", async ({ page }) => {
  await signedIn(page, "ada");
  await page.goto(A);
  await page
    .getByRole("listitem")
    .filter({ hasText: "Developer to ML developer" })
    .getByRole("link", { name: "Open path" })
    .click();
  await expect(page).toHaveURL(new RegExp(`${PAIR}$`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Developer to ML developer");
  const count = page.getByTestId("path-count");
  await expect(count).toHaveText("1 of 3 done");

  const put = () => page.waitForResponse((r) => r.request().method() === "PUT" && r.ok());
  const saved = put();
  await page.getByRole("button", { name: "Stats: mark done" }).click();
  await saved;
  await expect(count).toHaveText("2 of 3 done");
  await expect(page.getByRole("button", { name: "Stats: mark not done" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.reload();
  await expect(count).toHaveText("2 of 3 done");
  expect((await dbProgress("ada")).map((r) => `${r.topic_id}:${r.state}`)).toEqual([
    "algebra:done",
    "stats:done",
  ]);

  const undone = put();
  await page.getByRole("button", { name: "Stats: mark not done" }).click();
  await undone;
  await expect(count).toHaveText("1 of 3 done");
  await page.reload();
  await expect(count).toHaveText("1 of 3 done");
  await expect(page.getByRole("button", { name: "Stats: mark done" })).toBeVisible();

  // Home reflects the persisted count.
  await page.goto(A);
  await expect(page.getByText("1 of 3 topics done")).toBeVisible();
  await page.goto(PAIR);
  await axeBoth(page, "path detail");
});

test("an unassigned pair, an unknown pair and a malformed pair are 404", async ({ page }) => {
  await signedIn(page, "ada");
  for (const path of [
    `${A}/paths/dev/dev2`, // both exist in the catalog, never assigned to Alpha
    `${A}/paths/ml-dev/dev`,
    `${A}/paths/nope/ml-dev`,
    `${A}/paths/dev/ml-dev%3Bdrop`,
  ]) {
    await expectDenied(page, path);
  }
});

test("paused member sees the static paused page with no tenant data, axe clean", async ({
  page,
}) => {
  await signedIn(page, "pia");
  for (const path of [A, PAIR]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Your access is paused" })).toBeVisible();
    await expect(page.getByText("Contact your company admin to restore it.")).toBeVisible();
    await expect(page.getByText("Developer")).toHaveCount(0);
  }
  await page.goto(A);
  await axeBoth(page, "paused");
});

test("a member of a tenant with no assignments sees the empty state, axe clean", async ({
  page,
}) => {
  await signedIn(page, "eve");
  await page.goto(`/t/${SLUG.empty}`);
  await expect(page.getByText("Your company has not assigned a path yet")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "topics done" })).toHaveCount(0);
  await axeBoth(page, "empty");
});

test("admin link appears for admins only and leads to the admin view", async ({ page }) => {
  await signedIn(page, "adminA");
  await page.goto(A);
  const link = page.getByRole("link", { name: "Admin" });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`${A}/admin$`));

  const learner = await page.context().browser()!.newContext();
  const p2 = await learner.newPage();
  await learner.addCookies([await issueSession("ada")]);
  await p2.goto(`${new URL(page.url()).origin}${PAIR}`);
  await expect(p2.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await expectDenied(p2, `${new URL(page.url()).origin}${A}/admin/members`, [
    "e2e-admin-a",
    "e2e-pia",
  ]);
  await learner.close();
});

test("tenant B session cannot read or write tenant A through pages or the progress API", async ({
  page,
  baseURL,
}) => {
  // Bob's real session token, presented under Alpha's cookie name: the strongest cross-tenant attempt a browser can make.
  await signedIn(page, "bob", SLUG.alpha);
  for (const path of [A, PAIR, `${A}/paths/dev2/ml-dev`]) {
    await expectDenied(page, path, ["Developer to ML developer", "algebra", "Stats"]);
  }
  const get = await page.request.get(`${A}/api/progress`);
  expect([401, 403, 404]).toContain(get.status());
  expect(await get.text()).not.toContain("algebra");
  const put = await page.request.put(`${A}/api/progress/algebra`, {
    data: { state: "done" },
    headers: { origin: baseURL! },
  });
  expect([401, 403, 404]).toContain(put.status());
  expect((await dbProgress("bob")).map((r) => r.topic_id)).toEqual(["stats"]);
  expect((await dbProgress("ada")).map((r) => r.topic_id)).toEqual(["algebra"]);

  // Bob's own tenant works and shows only Bravo's data.
  await page.context().clearCookies();
  await signedIn(page, "bob");
  await page.goto(`/t/${SLUG.bravo}`);
  await expect(page.getByText(`at ${ORG.bravo}`)).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "topics done" })).toHaveCount(1);
  await expect(page.getByText("Developer two to ML developer")).toBeVisible();
  expect(await page.content()).not.toContain(ORG.alpha);
  // Alpha's first pair is not assigned to Bravo.
  await expectDenied(page, `/t/${SLUG.bravo}/paths/dev/ml-dev`, ["Developer to ML developer"]);
});

test("no session on a learner page redirects to that tenant's login", async ({ page }) => {
  await page.goto(A);
  await expect(page).toHaveURL(new RegExp(`${A}/login$`));
  await page.goto(PAIR);
  await expect(page).toHaveURL(new RegExp(`${A}/login$`));
});

// T-158: the tenant layout no longer renders the company name; only public routes and guarded pages do, so a tenant B
// session cannot see tenant A's name on A's URLs.
test("tenant B session does not see tenant A's company name on A's pages", async ({ page }) => {
  await signedIn(page, "bob", SLUG.alpha);
  await expectDenied(page, A, [ORG.alpha]);
});

// T-158 accepted risk: denied pages are HTTP 200 (loading.tsx streams first), so we assert the body instead: the
// not-found UI is shown and no tenant string is present. Pages carry robots noindex, which keeps the 200 from
// being indexed as a soft 404.
test("denied learner pages show the not-found UI, no tenant strings, noindex", async ({ page }) => {
  await signedIn(page, "bob", SLUG.alpha);
  for (const path of [A, PAIR, `${A}/admin`, `${A}/admin/members`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    const html = await page.content();
    for (const h of [ORG.alpha, ORG.bravo, "e2e-admin-a", "e2e-pia", "Developer"]) {
      expect(html, `${path} leaks ${h}`).not.toContain(h);
    }
  }
});

test("anonymous visitor still sees the company name on the login page", async ({ page }) => {
  await page.goto(`${A}/login`);
  await expect(page.getByText(ORG.alpha, { exact: true })).toBeVisible();
});

test("confirm page shows Continue (not the error) for a valid fragment, even in dev strict mode", async ({
  page,
}) => {
  const token = await issueLoginToken("ada");
  await page.goto(`${A}/login/verify#t=${token}`);
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
  await expect(page.getByText("This link does not work")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(new RegExp(`${A}$`));
});

// T-162: company pages carry no public marketing navigation and no footer "For teams" link, but keep the logo link and
// the header, main and footer landmarks. The public site is unchanged.
const NAV_NAMES = ["Browse roadmaps", "Learn", "See an example"];
async function expectCompanyChrome(page: Page, label: string) {
  for (const n of NAV_NAMES) {
    await expect(page.getByRole("link", { name: n, exact: true }), `${label}: ${n}`).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "For teams" }), `${label}: For teams`).toHaveCount(0);
  await expect(page.getByRole("banner").first(), `${label}: banner`).toBeVisible();
  await expect(page.getByRole("link", { name: /learn anything faster/i }).first()).toBeVisible();
  await expect(page.getByRole("main"), `${label}: main`).toHaveCount(1);
  await expect(page.getByRole("contentinfo"), `${label}: footer`).toHaveCount(1);
}

test("company pages hide the public nav and For teams link, keep logo and landmarks", async ({
  page,
}) => {
  const token = await issueLoginToken("ada");
  for (const path of [`${A}/login`, `${A}/login/verify#t=${token}`, `${A}/invite`]) {
    await page.goto(path);
    await expectCompanyChrome(page, path);
  }
  await page.goto(`${A}/login`);
  await expect(page.getByText(ORG.alpha, { exact: true })).toBeVisible(); // company name line

  await signedIn(page, "ada");
  for (const path of [A, PAIR]) {
    await page.goto(path);
    await expect(page.getByRole("main")).toBeVisible();
    await expectCompanyChrome(page, path);
  }

  await page.context().clearCookies();
  await signedIn(page, "pia");
  await page.goto(A);
  await expect(page.getByRole("heading", { name: "Your access is paused" })).toBeVisible();
  await expectCompanyChrome(page, "paused");

  await page.context().clearCookies();
  await signedIn(page, "adminA");
  for (const path of [`${A}/admin`, `${A}/admin/members`, `${A}/admin/paths`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectCompanyChrome(page, path);
  }
});

test("public pages keep the nav links and the footer For teams link", async ({ page }) => {
  for (const path of ["/", "/for-teams"]) {
    await page.goto(path);
    for (const n of NAV_NAMES) {
      await expect(
        page.getByRole("link", { name: n, exact: true }).first(),
        `${path}: ${n}`,
      ).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "For teams" }).first()).toBeVisible();
  }
});

test("admin settings swatch is striped with no accent and members table scroll region is labelled, axe clean", async ({
  page,
}) => {
  await signedIn(page, "adminA");
  await page.goto(`${A}/admin`);
  const swatch = page.getByTestId("accent-swatch");
  await expect(swatch).toHaveAttribute("data-state", /empty|set/);
  await page.setViewportSize({ width: 375, height: 800 });
  await expectNoA11yViolations(page, { label: "settings 375" });
  await page.goto(`${A}/admin/members`);
  const region = page.getByRole("region", { name: "Members table" });
  await expect(region).toHaveAttribute("tabindex", "0");
  expect(await page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")).toBe(
    true,
  );
  await axeBoth(page, "members");
  await page.goto(`${A}/admin`);
  await axeBoth(page, "settings");
});

// T-163 -----------------------------------------------------------------------------------------------------------

const BANNED = /permission|assignment|assigned|deactivated/i;

async function snapshot(page: Page, path: string, settle = false) {
  const res = await page.goto(path);
  if (settle) await page.waitForLoadState("networkidle"); // a guarded page may redirect after streaming
  const headers = { ...(res?.headers() ?? {}) };
  for (const h of [
    "date",
    "etag",
    "content-length",
    "set-cookie",
    "x-request-id",
    "server-timing",
    "x-nextjs-cache",
  ]) {
    delete headers[h];
  }
  return {
    status: res?.status() ?? 0,
    headers,
    title: await page.title(),
    robots: await page
      .locator('meta[name="robots"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute("content"))),
    text: await page.locator("body").innerText(),
  };
}

test("public not-found is branded, linked, copy-clean, axe clean, no horizontal scroll", async ({
  page,
}) => {
  await page.goto("/no-such-page");
  await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
  await expect(page.getByText("This page could not be found")).toHaveCount(0);
  await expect(page.getByRole("banner").getByRole("link").first()).toBeVisible(); // logo
  await expect(
    page.getByRole("link", { name: "Browse roadmaps", exact: true }).last(),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Learn", exact: true }).last()).toBeVisible();
  expect(await page.locator("body").innerText()).not.toMatch(BANNED);
  expect(await page.locator("body").innerText()).not.toContain("no-such-page");
  await axeBoth(page, "public not-found");
  expect(await page.locator("html").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
});

test("company not-found is branded with the company header, no public nav, one link home", async ({
  page,
}) => {
  await signedIn(page, "ada");
  await page.goto(`${A}/paths/dev/dev2`);
  await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
  await expect(page.getByText("This page could not be found")).toHaveCount(0);
  await expectCompanyChrome(page, "company not-found");
  const main = page.getByRole("main");
  await expect(main.getByRole("link")).toHaveCount(1);
  await expect(main.getByRole("link")).toHaveAttribute("href", A);
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(BANNED);
  expect(text).not.toContain("dev2");
  await axeBoth(page, "company not-found");
  expect(await page.locator("html").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
});

test("a denied object and a nonexistent object render identical not-found pages, status and headers", async ({
  page,
}) => {
  await signedIn(page, "ada");
  const denied = await snapshot(page, `${A}/paths/dev/dev2`); // exists in the catalog, never assigned to Alpha
  const missing = await snapshot(page, `${A}/paths/zzz/yyy`);
  expect(denied.text).toContain(NOT_FOUND);
  expect(denied.robots.join(",")).toContain("noindex");
  expect(denied).toEqual(missing);
  for (const t of [denied.text, missing.text]) {
    expect(t).not.toMatch(BANNED);
    expect(t).not.toContain("dev2");
  }
});

test("an unknown company slug renders the root page, no company name, same as an unknown public URL", async ({
  page,
}) => {
  const plain = await snapshot(page, "/no-such-page");
  const unknownCo = await snapshot(page, "/t/no-such-co/paths/dev/ml-dev");
  expect(unknownCo.text).toContain(NOT_FOUND);
  expect(unknownCo.text).not.toContain("no-such-co");
  for (const name of Object.values(ORG)) expect(unknownCo.text).not.toContain(name);
  expect(unknownCo.text).toBe(plain.text);
  expect(unknownCo.robots.join(",")).toContain("noindex");
});

// T-164 -----------------------------------------------------------------------------------------------------------
// The company name on the company not-found page is shown only to a verified member of that company. It is added by a
// server action after hydration, so the server HTML never carries it.

const DENIED = `${A}/paths/dev/dev2`;
const MISSING = `${A}/paths/zzz/yyy`;

// html differs per request (build ids), so it is only checked for leaks, not compared.
const compare = <T extends { html: string }>(r: T): Omit<T, "html"> => {
  const { html, ...rest } = { ...r };
  void html;
  return rest;
};

// Headers/status/robots from the document response, body text after the async name lookup has settled.
async function settled(page: Page, path: string, name?: string) {
  const shot = await snapshot(page, path);
  await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
  if (name) await expect(page.getByText(name, { exact: true })).toBeVisible();
  else await page.waitForTimeout(800); // give the lookup time to (wrongly) show a name
  return {
    ...shot,
    text: await page.locator("body").innerText(),
    html: await page.content(),
  };
}

test("a signed-in member sees the company name on denied and nonexistent pages, otherwise identical", async ({
  page,
}) => {
  await signedIn(page, "ada");
  const denied = await settled(page, DENIED, ORG.alpha);
  const missing = await settled(page, MISSING, ORG.alpha);
  expect(compare(denied)).toEqual(compare(missing));
  expect(denied.robots.join(",")).toContain("noindex");
  expect(denied.text).toContain(ORG.alpha);
  expect(denied.text).not.toContain(ORG.bravo);
  expect(denied.text).not.toMatch(BANNED);
  expect(denied.text).not.toContain("dev2");
  await axeBoth(page, "company not-found (member)");
  expect(await page.locator("html").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
});

// Signed-out, deactivated and other-company viewers without a cookie for A are redirected to the company's sign-in
// (which shows the name by design) for guarded pages, so only a replayed cookie reaches the company not-found page.
// Whenever the not-found page is shown, it carries no name. The unrouted path renders the public not-found page.
const UNROUTED = `${A}/no-such-page`;
for (const [label, setup] of [
  ["a signed-out visitor", async () => undefined],
  ["a tenant B member", (p: Page) => signedIn(p, "bob", SLUG.bravo)],
  [
    "a tenant B session replayed under A's cookie name",
    (p: Page) => signedIn(p, "bob", SLUG.alpha),
  ],
  ["a deactivated member of A", (p: Page) => signedIn(p, "pia")],
  [
    "a member with an expired session",
    async (p: Page) => p.context().addCookies([await issueSession("ada", undefined, true)]),
  ],
] as const) {
  test(`${label} sees no company name on A's not-found pages, denied equals nonexistent`, async ({
    page,
  }) => {
    await setup(page);
    const seen = [];
    for (const path of [DENIED, MISSING, UNROUTED]) {
      const shot = await snapshot(page, path, true);
      await page.waitForTimeout(1000);
      const text = await page.locator("body").innerText();
      const html = await page.content();
      const isNotFound = text.includes(NOT_FOUND);
      if (isNotFound) {
        expect(html, path).not.toContain(ORG.alpha);
        expect(text, path).not.toContain(ORG.bravo);
        expect(shot.robots.join(","), path).toContain("noindex");
        expect(text, path).not.toMatch(BANNED);
      }
      seen.push({ path, isNotFound, shot: { ...shot, text } });
    }
    // An unrouted URL under A is the public not-found page for every viewer.
    expect(seen[2]?.isNotFound).toBe(true);
    // Denied and nonexistent are identical for this viewer, whatever page that viewer ends up on.
    expect(seen[0]?.isNotFound).toBe(seen[1]?.isNotFound);
    expect(seen[0]?.shot).toEqual(seen[1]?.shot);
    await axeBoth(page, `company not-found (${label})`);
    expect(await page.locator("html").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      false,
    );
  });
}

test("an unknown company slug shows no company name, even for a member of A", async ({ page }) => {
  await signedIn(page, "ada");
  const plain = await snapshot(page, "/no-such-page");
  const unknownCo = await snapshot(page, "/t/no-such-co/paths/dev/ml-dev");
  await page.waitForTimeout(500);
  expect(unknownCo.text).toBe(plain.text);
  expect(await page.locator("body").innerText()).not.toContain(ORG.alpha);
  expect(unknownCo.robots.join(",")).toContain("noindex");
});

// T-165 -----------------------------------------------------------------------------------------------------------
// The name line is reserved from first paint, so the heading does not move when a member's name arrives, and a
// non-member's page has the same layout and the same empty aria-hidden placeholder.
const headingTop = (page: Page) =>
  page.getByRole("heading", { name: NOT_FOUND }).evaluate((el) => el.getBoundingClientRect().top);
const placeholder = (page: Page) =>
  page
    .getByRole("heading", { name: NOT_FOUND })
    .evaluate((el) => el.previousElementSibling?.outerHTML ?? "none");

// Holds the name lookup (a server action POST) until released, to measure before the name appears.
async function holdNameLookup(page: Page) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(`**${A}/**`, async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await gate;
    await route.continue();
  });
  return release;
}

for (const width of [1280, 375]) {
  test(`company not-found name line is reserved: no shift for a member, same layout and markup for a non-member at ${width}px`, async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await signedIn(page, "ada");
    const release = await holdNameLookup(page);
    await page.goto(MISSING);
    await expect(page.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
    const before = await headingTop(page);
    const memberPre = await placeholder(page);
    expect(memberPre).toContain('aria-hidden="true"');
    release();
    await expect(page.getByText(ORG.alpha, { exact: true })).toBeVisible();
    const after = await headingTop(page);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);

    // signed-out visitors are redirected to sign-in before the not-found page (see T-164), so replayed cookies are used.
    for (const who of ["tenant B"] as const) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 } });
      const other = await ctx.newPage();
      if (who === "tenant B") await signedIn(other, "bob", SLUG.alpha);
      await other.goto(MISSING);
      await expect(other.getByRole("heading", { name: NOT_FOUND })).toBeVisible();
      await other.waitForTimeout(800);
      expect(Math.abs((await headingTop(other)) - after), who).toBeLessThanOrEqual(1);
      expect(await placeholder(other), who).toBe(memberPre);
      const html = await other.content();
      expect(html, who).not.toContain(ORG.alpha);
      await ctx.close();
    }
    const dir = "/private/tmp/claude-501/s/032271455266/scratchpad/ui-review-165";
    await page.screenshot({ path: `${dir}/member-${width}.png` });
  });
}

// The invite page reads the token from the fragment once; React strict mode (next dev) runs the effect twice.
test("invite link offers Join and drops the token from the address bar", async ({ page }) => {
  await page.goto(`${A}/invite#t=${"x".repeat(43)}`);
  await expect(page.getByRole("button", { name: "Join" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${A}/invite$`));
});
