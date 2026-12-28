import { describe, expect, it } from "vitest";
import { csvCell, csvRow, exportFilename, membersCsv } from "./csv";

describe("csvCell", () => {
  it.each(["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])("neutralises %j", (v) => {
    expect(csvCell(v).replace(/^"/, "").startsWith("'")).toBe(true);
  });
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
    expect(csvCell("plain")).toBe("plain");
  });
  it("prefixes and quotes the HYPERLINK payload", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });
  it("joins a row", () => expect(csvRow(["a", "b,c"])).toBe('a,"b,c"'));
});

describe("membersCsv", () => {
  it("has BOM, header, CRLF rows and no ids", () => {
    const out = membersCsv({
      paths: [{ fromRole: "a", toRole: "b", label: "A to B", total: 2 }],
      rows: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          email: `x${String.fromCharCode(64)}example.test`,
          role: "learner",
          status: "active",
          lastActive: null,
          done: [1],
        },
      ],
      total: 1,
      page: 1,
      pageCount: 1,
    });
    expect(out).toBe(
      `\uFEFFEmail,Role,Status,A to B,Last active\r\nx${String.fromCharCode(64)}example.test,Learner,Active,1 of 2,Never\r\n`,
    );
  });
  it("filename has only a date", () =>
    expect(exportFilename(new Date("2026-12-28T10:00:00Z"))).toBe(
      "members-progress-2026-12-28.csv",
    ));
});
