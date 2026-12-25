// Pure helpers for the one-time import (T-146 design 4.3). No React, no DB, no network.
import { IMPORT_MAX_TOPICS, type ProgressStateT } from "./schemas";
// Structural slice of lib/learn Progress (kept local so this pure module has no DOM-typed imports).
export interface BrowserProgress {
  firstOpened: Record<string, unknown>;
  items: Record<string, { seenAt?: number | undefined }>;
}

/**
 * Browser progress -> import body. Only topic ids with a state leave the browser: firstOpened keys become
 * `opened`, ids with a seenAt become `done`. Answers, favourites, `last` and every timestamp are dropped.
 */
export function buildImportPayload(p: BrowserProgress): { topics: Record<string, ProgressStateT> } {
  const topics: Record<string, ProgressStateT> = {};
  for (const id of Object.keys(p.firstOpened)) topics[id] = "opened";
  for (const [id, item] of Object.entries(p.items)) {
    if (item.seenAt !== undefined) topics[id] = "done";
  }
  const keys = Object.keys(topics).slice(0, IMPORT_MAX_TOPICS);
  return { topics: Object.fromEntries(keys.map((k) => [k, topics[k]!])) };
}

/** Keeps only ids that exist in the catalog. Never throws. */
export function filterKnownTopics(ids: readonly string[], known: ReadonlySet<string>): string[] {
  return ids.filter((id) => known.has(id));
}
