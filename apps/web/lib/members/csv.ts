// CSV encoder and members export (T-149). Hand-written, no dependency. Pure; the handler is in csv-export.ts.
import type { MemberProgressPage } from "./progress-list";

export const EXPORT_ROW_CAP = 2000;
export const TOO_MANY_MESSAGE = "Too many members to export. Contact support.";
const BOM = "\uFEFF";
const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell: neutralise spreadsheet formulas (leading quote), then quote when it has a comma, quote or line break. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) || safe !== value ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const csvRow = (cells: string[]): string => cells.map(csvCell).join(",");

const ROLE = { learner: "Learner", tenant_admin: "Admin" } as const;
const STATUS = { invited: "Invited", active: "Active", deactivated: "Deactivated" } as const;

/** Same columns as the admin table. No ids. Lines end with CRLF. */
export function membersCsv(data: MemberProgressPage): string {
  const header = ["Email", "Role", "Status", ...data.paths.map((p) => p.label), "Last active"];
  const lines = [csvRow(header)];
  for (const m of data.rows) {
    lines.push(
      csvRow([
        m.email,
        ROLE[m.role],
        STATUS[m.status],
        ...data.paths.map((p, i) => (p.total === 0 ? "-" : `${m.done[i]} of ${p.total}`)),
        m.lastActive ? m.lastActive.toISOString().slice(0, 10) : "Never",
      ]),
    );
  }
  return BOM + lines.join("\r\n") + "\r\n";
}

export const exportFilename = (now = new Date()): string =>
  `members-progress-${now.toISOString().slice(0, 10)}.csv`;
