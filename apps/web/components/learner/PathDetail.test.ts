// T-155: toggle rollback and 429 message (pure logic), path detail HTML leaks no email or member name.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { toggleTopic, retryMessage, nextState, type StateMap } from "@/lib/learner/toggle";
import { PathDetail } from "./PathDetail";

function store(init: StateMap) {
  let m = init;
  const seen: StateMap[] = [];
  return {
    get: () => m,
    set: (n: StateMap) => {
      m = n;
      seen.push(n);
    },
    seen,
    now: () => m,
  };
}

describe("toggleTopic", () => {
  it("applies optimistically, then keeps it on success", async () => {
    const s = store({ a: "none" });
    const r = await toggleTopic(s.get, s.set, async () => ({}), "a");
    expect(r).toEqual({ ok: true });
    expect(s.seen[0]).toEqual({ a: "done" });
    expect(s.now()).toEqual({ a: "done" });
  });

  it("rolls back when the PUT fails", async () => {
    const s = store({ a: "opened" });
    const r = await toggleTopic(
      s.get,
      s.set,
      async () => {
        throw new Error("progress 500");
      },
      "a",
    );
    expect(s.seen[0]).toEqual({ a: "done" });
    expect(s.now()).toEqual({ a: "opened" });
    expect(r).toMatchObject({ ok: false });
  });

  it("429 gives the retry message; network errors a different one; done flips to opened", async () => {
    const s = store({ a: "done" });
    const r = await toggleTopic(
      s.get,
      s.set,
      async () => {
        throw new Error("progress 429");
      },
      "a",
    );
    expect(r).toEqual({ ok: false, message: retryMessage(new Error("progress 429")) });
    expect(retryMessage(new Error("progress 429"))).toContain("Too many");
    expect(retryMessage(new TypeError("fetch failed"))).toContain("connection");
    expect(nextState("done")).toBe("opened");
    expect(nextState("none")).toBe("done");
  });
});

describe("path detail HTML", () => {
  const detail = {
    fromName: "From",
    toName: "To",
    topics: [
      { id: "t2", name: "Topic two", area: "ml", status: "done" as const },
      { id: "t3", name: "Topic three", area: "ml", status: "none" as const },
    ],
    done: 1,
    roadmapHref: "/roadmap/a/b",
  };
  const render = (d = detail, isAdmin = false) =>
    renderToStaticMarkup(
      createElement(PathDetail, { slug: "alpha", isAdmin, from: "a", to: "b", detail: d }),
    );

  it("shell: admin link only for admins, none in learner HTML; Home and Sign out always", () => {
    expect(render(detail, true)).toContain('href="/t/alpha/admin"');
    const learner = render(detail, false);
    expect(learner).not.toContain("/admin");
    expect(learner).toContain('href="/t/alpha"');
    expect(learner).toContain("Sign out");
  });

  it("lists topics in order with states, links to the public roadmap, no email", () => {
    const html = render();
    expect(html.indexOf("Topic two")).toBeLessThan(html.indexOf("Topic three"));
    expect(html).toContain("1 of 2 done");
    expect(html).toContain('href="/roadmap/a/b"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toMatch(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i);
  });

  it("empty path shows the empty state and no toggles", () => {
    const html = render({ ...detail, topics: [], done: 0 });
    expect(html).toContain("This path has no topics yet");
    expect(html).not.toContain("aria-pressed");
  });
});
