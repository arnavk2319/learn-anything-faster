// Pure toggle logic for the path detail island (T-155): optimistic apply, rollback on failure, message choice.
import type { TopicStatus } from "./path-detail";

export type StateMap = Record<string, TopicStatus>;
export type Put = (topicId: string, state: "opened" | "done") => Promise<unknown>;

/** Done flips back to opened; anything else becomes done. v1 has no separate start control. */
export const nextState = (s: TopicStatus): "opened" | "done" => (s === "done" ? "opened" : "done");

export function retryMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : "";
  return m.endsWith(" 429")
    ? "Too many changes just now. Wait a moment, then retry."
    : "Could not save that change. Check your connection, then retry.";
}

export const countDone = (m: StateMap, ids: string[]) => ids.filter((i) => m[i] === "done").length;

/** Applies the change, calls put, and returns the final map: rolled back (previous value) when put throws. */
export async function toggleTopic(
  get: () => StateMap,
  set: (m: StateMap) => void,
  put: Put,
  topicId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const prev = get()[topicId] ?? "none";
  set({ ...get(), [topicId]: nextState(prev) });
  try {
    await put(topicId, nextState(prev));
    return { ok: true };
  } catch (e) {
    set({ ...get(), [topicId]: prev });
    return { ok: false, message: retryMessage(e) };
  }
}
