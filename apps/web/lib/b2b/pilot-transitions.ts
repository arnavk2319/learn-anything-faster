// Select options for the pilot form: the live (curated) moves from the catalog, as "<from>:<to>" values.
import { getCatalog } from "@/lib/roadmap/catalog";
import type { RoadmapDb } from "@/lib/roadmap/service";
import { transitionValue, type PilotTransitionOption } from "@/lib/forms/pilot";

export async function livePilotOptions(db: RoadmapDb): Promise<PilotTransitionOption[]> {
  try {
    return (await getCatalog(db))
      .filter((e) => e.status === "live")
      .map((e) => ({
        value: transitionValue(e.from, e.to),
        label: `${e.fromName} to ${e.toName}`,
      }));
  } catch {
    // The catalog is a convenience here: without it the form still works with "Other" only.
    return [];
  }
}

export async function liveTransitionValues(db: RoadmapDb): Promise<string[]> {
  return (await livePilotOptions(db)).map((o) => o.value);
}
