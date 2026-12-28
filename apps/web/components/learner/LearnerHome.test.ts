// T-154: learner home HTML never carries an email or another member's data; states render; no hardcoded hex.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LearnerHome } from "./LearnerHome";
import { PausedNotice } from "./PausedNotice";

describe("learner home HTML", () => {
  const path = {
    id: "p1",
    fromName: "Full-stack engineer",
    toName: "ML engineer",
    assignedAt: new Date("2026-01-02T00:00:00Z"),
    total: 4,
    done: 1,
    roadmapHref: "/roadmap/a/b",
    fromRole: "a",
    toRole: "b",
  };
  const render = (isAdmin: boolean, paths = [path]) =>
    renderToStaticMarkup(
      createElement(LearnerHome, { slug: "alpha", orgName: "Alpha Co", isAdmin, paths }),
    );

  it("shows own progress and contains no email address", () => {
    const html = render(false);
    expect(html).toContain("1 of 4 topics done");
    expect(html).not.toMatch(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i);
    expect(html).not.toContain("/admin");
  });

  it("path card links to the in-tenant path page, with the public roadmap as a secondary link", () => {
    const html = render(false);
    expect(html).toContain('href="/t/alpha/paths/a/b"');
    expect(html).toContain('href="/roadmap/a/b"');
    expect(html).toContain('href="/t/alpha"');
    expect(html).toContain("Sign out");
  });

  it("admin sees the Admin link; empty tenant shows the empty state without admin wording", () => {
    expect(render(true)).toContain('href="/t/alpha/admin"');
    const empty = render(false, []);
    expect(empty).toContain("Your company has not assigned a path yet");
    expect(empty.toLowerCase()).not.toContain("admin");
  });

  it("paused page carries no tenant data", () => {
    const html = renderToStaticMarkup(createElement(PausedNotice));
    expect(html).toContain("Your access is paused");
    expect(html).not.toContain("Alpha");
    expect(html).not.toMatch(/\/t\//);
  });

  it("home page and loading file contain no hardcoded hex", () => {
    for (const f of [
      "../../app/t/[slug]/page.tsx",
      "../../app/t/[slug]/loading.tsx",
      "../../app/t/[slug]/error.tsx",
      "./LearnerHome.tsx",
      "./LearnerNav.tsx",
      "../admin/AdminNav.tsx",
      "./PausedNotice.tsx",
      "./SignOutButton.tsx",
    ])
      expect(readFileSync(new URL(f, import.meta.url), "utf8")).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
