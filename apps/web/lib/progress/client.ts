// Browser client for tenant progress (T-146). Only imported by tenant (/t/[slug]) pages; B2C pages keep the
// localStorage path in lib/learn/progress.ts and never import this file (no /api/progress call on the B2C host).
import type { ProgressRowT, ProgressStateT } from "./schemas";

export const progressKey = (slug: string) => ["progress", slug] as const;
export type ProgressList = { topics: ProgressRowT[]; importAvailable: boolean };

const base = (slug: string) => `/t/${encodeURIComponent(slug)}/api/progress`;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  if (!res.ok) throw new Error(`progress ${res.status}`);
  return (await res.json()) as T;
}
const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const fetchProgress = (slug: string) => call<ProgressList>(base(slug));
export const setTopicState = (slug: string, topicId: string, state: ProgressStateT) =>
  call<ProgressRowT>(`${base(slug)}/${encodeURIComponent(topicId)}`, json("PUT", { state }));
export const importProgress = (slug: string, topics: Record<string, ProgressStateT>) =>
  call<{ imported: number; alreadyImported: boolean }>(
    `${base(slug)}/import`,
    json("POST", { topics }),
  );
