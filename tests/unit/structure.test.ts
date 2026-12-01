// The Builder's Jobs view grouping (client/src/lib/structure.ts, 4.0.2) is
// PRESENTATION ONLY: it must place every row exactly once, in file order, and
// never change the file. Fixtures go through the real collector (crontabLines),
// so the row kinds are what a 4.0 agent sends — including the hub's shape:
// a banner header, "# ── X ──" sections, description comments and blanks.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { crontabLines } from "../../server/fleet/collector";
import { editedRowText, rowsFromLines, serialize, type BuilderDoc } from "@/lib/builder";
import { contextLine, headingTitle, isDivider, placedIndices, structureOf } from "@/lib/structure";

const FIXTURES = path.join(__dirname, "..", "fixtures");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");
const load = (text: string): BuilderDoc => {
  const { lines, trailingNewline } = crontabLines(text, false);
  return rowsFromLines(lines, trailingNewline);
};
// CRLF is built here, not stored: git (core.autocrlf=input) would strip a fixture's \r
const CRLF = "# lone header\r\n# Audit: 2026-01-01\r\n0 1 * * * /bin/x\r\n";
const ALL = ["crontab.sections", "crontab.curated", "crontab.demo", "crontab.nonewline"];

describe("structure: every row placed once, in order; the file unchanged", () => {
  for (const name of ALL) {
    it(name, () => {
      const text = read(name);
      const doc = load(text);
      const before = JSON.stringify(doc);
      const s = structureOf(doc.rows);
      expect(placedIndices(s)).toEqual(doc.rows.map((_, i) => i));
      expect(JSON.stringify(doc)).toBe(before); // grouping never touches the rows
      expect(serialize(doc)).toBe(text); // byte for byte
      expect(s.jobCount).toBe(doc.rows.filter((r) => r.kind === "job").length);
    });
  }
  it("a CRLF file", () => {
    const doc = load(CRLF);
    expect(placedIndices(structureOf(doc.rows))).toEqual([0, 1, 2]);
    expect(serialize(doc)).toBe(CRLF);
  });
  it("an empty doc", () => {
    const s = structureOf([]);
    expect(s.sections).toEqual([]);
    expect(placedIndices(s)).toEqual([]);
  });
});

describe("structure of the hub shape (crontab.sections)", () => {
  const doc = load(read("crontab.sections"));
  const rows = doc.rows;
  const s = structureOf(rows);
  const text = (i: number) => rows[i].text;

  it("the header: the leading banner + blank, summarised by its first comment and Audited:", () => {
    expect(s.header).toEqual([0, 1, 2, 3, 4, 5]);
    expect(s.headerSummary).toEqual({ title: "node-a — user crontab (hub)", audited: "2026-11-30 — 9 jobs, 2 disabled" });
  });

  it("sections from # ── X ── headings, with job counts; env lines before the first heading", () => {
    expect(s.sections.map((x) => [x.title, x.jobs])).toEqual([["", 0], ["Monitoring", 3], ["Backups", 3], ["Housekeeping", 2]]);
    expect(s.headingCount).toBe(3);
    expect(s.sections[0].items.map((it) => (it.type === "line" ? it.style : "job"))).toEqual(["env", "env", "env", "blank"]);
  });

  it("description comments go into the job card; # name: is the job's name, not a row", () => {
    const mon = s.sections[1].items.filter((it) => it.type === "job");
    expect(mon[0]).toMatchObject({ desc: [rows.findIndex((r) => r.text.startsWith("# Poll"))], nameRow: null });
    const disk = mon[1];
    expect(disk.type === "job" && disk.desc.map(text)).toEqual(["# Disk usage watch; alerts above 90 %."]);
    expect(disk.type === "job" && disk.nameRow !== null && text(disk.nameRow)).toBe("# name: disk watch");
    // a comment with a blank line under it is NOT a description
    expect(mon[2].type === "job" && mon[2].desc).toEqual([]);
    expect(s.sections[1].items.some((it) => it.type === "line" && it.style === "comment" && text(it.index) === "# a free-standing note in the section")).toBe(true);
    // two description lines
    const backup = s.sections[2].items.find((it) => it.type === "job")!;
    expect(backup.type === "job" && backup.desc.map(text)).toEqual(["# Nightly database dump, kept 14 days.", "# Restore: see the runbook."]);
  });

  it("dividers and disabled jobs: a divider is a rule, a commented-out job is still a job", () => {
    const b = s.sections[2].items;
    expect(b.map((it) => (it.type === "line" ? it.style : "job"))).toEqual(["job", "job", "divider", "job", "blank"]);
  });

  it("an unedited file round-trips; editing a description changes only that line", () => {
    expect(serialize(doc)).toBe(read("crontab.sections"));
    const i = rows.findIndex((r) => r.text.startsWith("# Poll"));
    const edited = { ...doc, rows: rows.map((r, j) => (j === i ? { ...r, text: "# Poll the status page." } : r)) };
    const a = read("crontab.sections").split("\n");
    const b = serialize(edited).split("\n");
    expect(b.filter((l, j) => l !== a[j])).toEqual(["# Poll the status page."]);
    expect(a.length).toBe(b.length);
    // a job edit (the collapsed card's editor) still rewrites only its own line, layout kept
    const k = rows.findIndex((r) => r.text.includes("disk-watch"));
    const next = editedRowText(rows[k], { schedule: "*/20 * * * *" })!;
    expect(next).toBe("*/20  *  * * *   /home/user/bin/disk-watch --quiet >> /home/user/logs/disk-watch.log 2>&1");
  });

  it("the context line", () => {
    expect(contextLine("user", "node-a · hub", s)).toBe("user@node-a · hub · 8 jobs in 3 sections · comments and blank lines are preserved exactly");
    expect(contextLine("root", "n", structureOf(load("0 1 * * * /bin/x\n").rows))).toBe("root@n · 1 job · comments and blank lines are preserved exactly");
  });
});

describe("classification details", () => {
  it("dividers: only rule characters, at least three", () => {
    for (const t of ["# ======", "#------", "# ─────────", "# —————", "# ==== \r"]) expect(isDivider(t)).toBe(true);
    for (const t of ["# --", "# ── Backups ──", "# a - b", "#"]) expect(isDivider(t)).toBe(false);
  });
  it("headings: the plan's regex, and the title has more than rule characters", () => {
    expect(headingTitle("# ── Monitoring ────")).toBe("Monitoring");
    expect(headingTitle("# -- Backups --")).toBe("Backups");
    expect(headingTitle("#── X")).toBe("X");
    expect(headingTitle("# ── Housekeeping —\r")).toBe("Housekeeping");
    expect(headingTitle("# ───────")).toBeNull();
    expect(headingTitle("# a note")).toBeNull();
  });
  it("comments directly on the first job are its description, not the header (CRLF file)", () => {
    const doc = load(CRLF);
    const s = structureOf(doc.rows);
    expect(s.header).toEqual([]);
    expect(s.sections[0].items[0]).toMatchObject({ type: "job", index: 2, desc: [0, 1] });
    expect(doc.rows[0].text).toBe("# lone header\r"); // the \r is really there
    expect(serialize(doc)).toBe(CRLF);
  });
  it("a line cron can't parse is its own row: never a description or a header line", () => {
    const doc = load("# head\nalpha\n0 1 * * * /bin/x\n");
    const s = structureOf(doc.rows);
    expect(doc.rows[1].kind).toBe("comment"); // what the collector sends
    expect(s.header).toEqual([0]);
    expect(s.sections[0].items).toEqual([{ type: "line", index: 1, style: "comment" }, { type: "job", index: 2, desc: [], nameRow: null }]);
  });
  it("a file of comments only is all header", () => {
    const s = structureOf(load("# a\n\n# b\n").rows);
    expect(s.header).toEqual([0, 1, 2]);
    expect(s.sections).toEqual([]);
  });
});
