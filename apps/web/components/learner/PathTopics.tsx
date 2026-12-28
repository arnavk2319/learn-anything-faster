"use client";
// Done toggles for one assigned path (T-155). Optimistic via TanStack Query cache; rolls back on error and
// announces the result in a polite live region. Targets are at least 44px (hit-area / --hit-min).
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { ProgressBar } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { setTopicState } from "@/lib/progress/client";
import type { PathTopic } from "@/lib/learner/path-detail";
import { countDone, toggleTopic, type StateMap } from "@/lib/learner/toggle";

const LABEL = { none: "Not started", opened: "Opened", done: "Done" } as const;

function Inner({
  slug,
  from,
  to,
  topics,
  roadmapHref,
}: {
  slug: string;
  from: string;
  to: string;
  topics: PathTopic[];
  roadmapHref: string;
}) {
  const key = ["learner-path", slug, from, to] as const;
  const qc = useQueryClient();
  const initial: StateMap = Object.fromEntries(topics.map((t) => [t.id, t.status]));
  const { data: states = initial } = useQuery<StateMap>({
    queryKey: key,
    queryFn: () => Promise.resolve(initial),
    initialData: initial,
    staleTime: Infinity,
  });
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null);
  const [announce, setAnnounce] = useState("");
  const [pending, setPending] = useState(false);

  async function toggle(id: string) {
    if (pending) return;
    setPending(true);
    setFailed(null);
    const r = await toggleTopic(
      () => qc.getQueryData<StateMap>(key) ?? initial,
      (m) => qc.setQueryData<StateMap>(key, m),
      (topicId, state) => setTopicState(slug, topicId, state),
      id,
    );
    setPending(false);
    const t = topics.find((x) => x.id === id);
    if (r.ok) {
      const now = (qc.getQueryData<StateMap>(key) ?? initial)[id];
      setAnnounce(`${t?.name ?? "Topic"} marked ${now === "done" ? "done" : "not done"}`);
    } else setFailed({ id, message: r.message });
  }

  const ids = topics.map((t) => t.id);
  const done = countDone(states, ids);
  const pct = topics.length === 0 ? 0 : Math.round((done / topics.length) * 100);
  return (
    <>
      <div className="flex max-w-md flex-col gap-2">
        <p className="text-[length:var(--text-ui)] font-medium" data-testid="path-count">
          {done} of {topics.length} done
        </p>
        <ProgressBar value={pct} label="Path progress" />
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>
      {failed ? (
        <div
          role="alert"
          className="flex max-w-xl flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4"
        >
          <p>{failed.message}</p>
          <Button variant="secondary" disabled={pending} onClick={() => void toggle(failed.id)}>
            Retry
          </Button>
        </div>
      ) : null}
      <ol className="flex flex-col gap-3">
        {topics.map((t, i) => {
          const s = states[t.id] ?? "none";
          return (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4 shadow-1"
            >
              <div className="min-w-0">
                <p className="text-[length:var(--text-small)] text-muted-foreground">
                  {i + 1}. {t.area}
                </p>
                <Link
                  href={roadmapHref}
                  className="hit-area inline-flex min-h-(--hit-min) items-center font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
                >
                  {t.name}
                </Link>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-[length:var(--text-small)]">{LABEL[s]}</span>
                <Button
                  variant={s === "done" ? "secondary" : "primary"}
                  aria-pressed={s === "done"}
                  aria-label={`${t.name}: ${s === "done" ? "mark not done" : "mark done"}`}
                  disabled={pending}
                  onClick={() => void toggle(t.id)}
                >
                  {s === "done" ? "Done" : "Mark done"}
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function PathTopics(props: React.ComponentProps<typeof Inner>) {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <Inner {...props} />
    </QueryClientProvider>
  );
}
