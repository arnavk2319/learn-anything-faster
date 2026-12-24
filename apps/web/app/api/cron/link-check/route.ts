import { lookup } from "node:dns/promises";
import { sharedDb } from "../../../../lib/db";
import { handleLinkCheck } from "../../../../lib/linkcheck/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60; // Hobby ceiling

export function GET(req: Request) {
  return handleLinkCheck(req, process.env.CRON_SECRET, sharedDb, {
    fetch,
    lookup: (h) => lookup(h, { all: true }),
    now: Date.now,
  });
}
