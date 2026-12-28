// T-156: admin nav carries a plain link back to the learner view.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AdminNav } from "./AdminNav";

it("links back to the learner view", () => {
  const html = renderToStaticMarkup(createElement(AdminNav, { slug: "alpha", current: "paths" }));
  expect(html).toContain('href="/t/alpha"');
  expect(html).toContain("Learner view");
});
