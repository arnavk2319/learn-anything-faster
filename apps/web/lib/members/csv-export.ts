// Members CSV export handler (T-149): one call to the T-148 listing on the guard's transaction, no second query.
import type { TenantTx } from "../db";
import { EXPORT_ROW_CAP, TOO_MANY_MESSAGE, exportFilename, membersCsv } from "./csv";
import { listMemberProgress } from "./progress-list";

/** One query (cap + 1 rows); above the cap nothing but the plain 413 message is returned. */
export async function exportMembersCsv(tx: TenantTx, now = new Date()): Promise<Response> {
  const data = await listMemberProgress(tx, {
    page: 1,
    sort: "name",
    dir: "asc",
    pageSize: EXPORT_ROW_CAP + 1,
  });
  if (data.total > EXPORT_ROW_CAP) {
    return new Response(TOO_MANY_MESSAGE, {
      status: 413,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "private, no-store",
      },
    });
  }
  return new Response(membersCsv(data), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${exportFilename(now)}"`,
      "cache-control": "private, no-store",
    },
  });
}
