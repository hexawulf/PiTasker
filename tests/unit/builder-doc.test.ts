// The Builder document model (client/src/lib/builder.ts): loading a crontab
// as rows and serialising it back must be BYTE-IDENTICAL when nothing was
// edited, and an edit + revert must give the byte-identical file back too.
// Fixtures: every crontab fixture (comments, blanks, env lines, CRON_TZ, a
// disabled job, redacted values) plus the 3.x rebuild path.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import type { CrontabSource, SourceLine } from "@shared/fleet";
import {
  applyToggles,
  defaultLogFile,
  jobLine,
  nameComment,
  parseJobLine,
  readToggles,
  rowName,
  rowsFromLegacy,
  rowsFromLines,
  serialize,
  editJobLine,
  editedRowText,
  isLineSchedule,
  rowKindOf,
} from "@/lib/builder";

const FIXTURES = path.join(__dirname, "..", "fixtures");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

/** The lines[] a 4.0 collector would send for `text` (kind per line, like B0's crontabLines). */
function linesOf(text: string): { lines: SourceLine[]; trailingNewline: boolean } {
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  const lines = (body ? body.split("\n") : []).map((raw) => {
    if (raw.trim() === "") return { kind: "blank", text: raw } as SourceLine;
    if (/^\s*(#|$)/.test(raw)) return { kind: "comment", text: raw } as SourceLine;
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(raw)) return { kind: "env", text: raw } as SourceLine;
    return { kind: "job", text: raw } as SourceLine;
  });
  return { lines, trailingNewline };
}

const roundTrip = (text: string) => {
  const { lines, trailingNewline } = linesOf(text);
  return serialize(rowsFromLines(lines, trailingNewline));
};

describe("round trip: every fixture is byte-identical", () => {
  it.each(["crontab.curated", "crontab.demo", "crontab.nonewline", "fleet/alpha/crontab"])("%s", (name) => {
    const text = read(name);
    expect(roundTrip(text)).toBe(text);
  });

  it("a fixture with comments, blanks, env lines, a disabled job and a redacted value", () => {
    const text = [
      "# header comment",
      "SHELL=/bin/sh",
      "",
      "# name: nightly backup",
      "0 3 * * * /home/user/bin/backup",
      "# 15 7 * * * /home/user/bin/disabled-job",
      "# DB_PASSWORD=[REDACTED]",
      "*/5 * * * * /home/user/bin/poll",
      "",
    ].join("\n");
    expect(roundTrip(text)).toBe(text);
  });

  it("an empty crontab with and without a final newline", () => {
    expect(roundTrip("")).toBe("");
    expect(roundTrip("\n")).toBe("\n");
  });
});

describe("edit + revert is byte-identical (through the real edit path, B2 review r4 M1)", () => {
  // what the page does: editedRowText for every schedule/command edit
  const edit = (doc: ReturnType<typeof rowsFromLines>, id: number, change: { schedule?: string; command?: string }) => {
    const row = doc.rows.find((r) => r.id === id)!;
    row.text = editedRowText(row, change)!;
  };

  it("an aligned line from the fixture: schedule edit and back", () => {
    const text = read("crontab.curated");
    const { lines, trailingNewline } = linesOf(text);
    const doc = rowsFromLines(lines, trailingNewline);
    const row = doc.rows.find((r) => r.kind === "job" && r.text.includes("disk-watch"))!;
    expect(row.text).toMatch(/\*\/15 {2}\* {2}\* \* \* {3}/); // the fixture line really is aligned
    edit(doc, row.id, { schedule: "*/20 * * * *" });
    expect(row.text).toMatch(/^\*\/20 {2}\* {2}\* \* \* {3}/); // the edit keeps the alignment
    expect(serialize(doc)).not.toBe(text);
    edit(doc, row.id, { schedule: "*/15 * * * *" }); // what ScheduleBuilder emits: single spaces
    expect(serialize(doc)).toBe(text);
  });

  it.each([
    ["tab-separated", "15\t7\t*\t*\t*\t/home/user/bin/x --flag"],
    ["trailing space", "15 7 * * * /home/user/bin/x  "],
    ["CRLF", "15 7 * * * /home/user/bin/x\r"],
    ["disabled + aligned", "# 15  7 * * *   /home/user/bin/x"],
    ["macro", "@daily   /home/user/bin/x"],
  ])("%s: schedule and command edits keep the layout; reverting restores the line", (_label, line) => {
    const doc = rowsFromLines([{ kind: "job", text: line }], true);
    const id = doc.rows[0].id;
    const parts = parseJobLine(line)!;
    edit(doc, id, { command: `${parts.command.trim()} --more` });
    if (line.endsWith("\r")) expect(doc.rows[0].text.endsWith("\r")).toBe(true);
    expect(doc.rows[0].text).toContain("--more");
    edit(doc, id, { command: parts.command.trim() });
    expect(doc.rows[0].text).toBe(line);
    if (!parts.schedule.startsWith("@")) {
      edit(doc, id, { schedule: "30 7 * * *" });
      expect(parseJobLine(doc.rows[0].text)!.schedule.split(/\s+/).join(" ")).toBe("30 7 * * *");
      edit(doc, id, { schedule: parts.schedule.split(/\s+/).join(" ") });
      expect(doc.rows[0].text).toBe(line);
    }
  });

  it("editJobLine changes only the part it is given", () => {
    expect(editJobLine("15  7 * * *   /bin/x", { schedule: "16 8 * * 1" })).toBe("16  8 * * 1   /bin/x");
    expect(editJobLine("15  7 * * *   /bin/x", { command: "/bin/y" })).toBe("15  7 * * *   /bin/y");
    expect(editJobLine("15 7 * * * /bin/x", { schedule: "@hourly" })).toBe("@hourly /bin/x");
    expect(editJobLine("not a job line", { schedule: "1 2 3 4 5" })).toBeNull();
  });
});

describe("composer round trip keeps the line (B2 review r5 #2)", () => {
  it("nice on then off before a log redirect restores the loaded spacing", () => {
    const line = "0 3 * * * /home/user/bin/backup   >> ~/logs/b.log 2>&1";
    const doc = rowsFromLines([{ kind: "job", text: line }], true);
    const row = doc.rows[0];
    const { toggles, base } = readToggles(parseJobLine(row.text)!.command);
    row.text = editedRowText(row, { command: applyToggles(base, { ...toggles, nice: true }) })!;
    expect(row.text).toContain("nice");
    const again = readToggles(parseJobLine(row.text)!.command);
    row.text = editedRowText(row, { command: applyToggles(again.base, { ...again.toggles, nice: false }) })!;
    expect(row.text).toBe(line);
  });
});

describe("rowKindOf (B2 review r5 #4: a free-text row takes the kind of its text)", () => {
  it.each([
    ["", "blank"],
    ["   ", "blank"],
    ["# a note", "comment"],
    ["# name: backup", "comment"],
    ["* * * * * /home/user/bin/x", "job"],
    ["# 0 3 * * * /home/user/bin/x", "job"],
    ["MAILTO=\"\"", "env"],
    ["PATH = /usr/bin:/bin", "env"],
    ["not a crontab line", "comment"],
  ])("%j → %s", (text, kind) => expect(rowKindOf(text)).toBe(kind));
});

describe("isLineSchedule (B2 review r4 M2: a sixth field must never reach the line)", () => {
  it.each([
    ["0 0 1 1 *", true],
    ["@daily", true],
    ["@reboot", true],
    ["0 0 1 1 * *", false],
    ["0 0 1 1", false],
    ["*/", false],
    ["0 3 * * ", false],
    ["@daily x", false],
    ["", false],
  ])("%j → %s", (expr, ok) => expect(isLineSchedule(expr)).toBe(ok));
});

describe("parseJobLine / jobLine", () => {
  it.each([
    ["15 7 * * * /home/user/bin/x --flag", "", "15 7 * * *", "/home/user/bin/x --flag"],
    ["@daily /home/user/bin/rotate", "", "@daily", "/home/user/bin/rotate"],
    ["# 15 7 * * * /home/user/bin/x", "# ", "15 7 * * *", "/home/user/bin/x"],
    ["#DISABLED 2026-08-01 (moved): */10 * * * * /home/user/bin/old-sync", "#DISABLED 2026-08-01 (moved): ", "*/10 * * * *", "/home/user/bin/old-sync"],
  ])("%s", (text, prefix, schedule, command) => {
    expect(parseJobLine(text)).toEqual({ prefix, schedule, command });
    expect(jobLine(parseJobLine(text)!)).toBe(text);
  });

  it("returns null for things that are not job lines", () => {
    expect(parseJobLine("SHELL=/bin/sh")).toBeNull(); // an env line
    expect(parseJobLine("15 7 * * /home/user/bin/x")).toBeNull(); // four fields, not five
    expect(parseJobLine("")).toBeNull();
  });
});

describe("names", () => {
  const rows = rowsFromLines(
    linesOf("# name: nightly backup\n0 3 * * * /home/user/bin/backup\n*/5 * * * * /home/user/bin/poll").lines,
    true,
  ).rows;
  it("a # name: comment directly above wins, else nameForJob", () => {
    expect(rowName(rows, 1)).toBe("nightly backup");
    expect(rowName(rows, 2)).toBe("poll");
  });
  it("the comment a rename writes", () => {
    expect(nameComment("My Job")).toBe("# name: My Job");
  });
});

describe("command composer toggles", () => {
  it("reads and re-applies the wrappers (order-stable)", () => {
    const cmd = "timeout 300 ionice -c2 nice -n 10 kuma-push-run.sh my-slug -- flock -n ~/locks/x.lock /home/user/bin/job >> ~/logs/job.log 2>&1";
    const { toggles, base } = readToggles(cmd);
    expect(base).toBe("/home/user/bin/job");
    expect(toggles).toEqual({ logFile: "~/logs/job.log", flock: "~/locks/x.lock", kumaSlug: "my-slug", nice: true, ionice: true, timeoutSec: 300 });
    expect(applyToggles(base, toggles)).toBe(cmd.replace("nice -n 10", "nice -n 10"));
  });

  it("adds the wrappers a plain command does not have", () => {
    expect(applyToggles("/home/user/bin/job", { logFile: defaultLogFile("Nightly Backup"), flock: null, kumaSlug: null, nice: true, ionice: false, timeoutSec: 60 }))
      .toBe("timeout 60 nice -n 10 /home/user/bin/job >> ~/logs/nightly-backup.log 2>&1");
  });

  it("a wrapper the builder did not write is not recognised (no silent rewrite)", () => {
    // anything that is not the exact form applyToggles writes stays in the base
    for (const cmd of [
      "timeout 2h /home/user/bin/job", // a unit would become bare seconds
      "nice -n 19 /home/user/bin/job", // a custom priority would become 10
      "ionice -c3 /home/user/bin/job", // ditto
      "/home/user/bin/job > /tmp/j.log 2>&1", // a single > is a truncate, not >>
    ]) {
      expect(readToggles(cmd)).toEqual({ toggles: { logFile: null, flock: null, kumaSlug: null, nice: false, ionice: false, timeoutSec: null }, base: cmd });
    }
  });

  it("spacing inside the base command survives a composer edit", () => {
    expect(applyToggles('echo "a  b"', { logFile: null, flock: null, kumaSlug: null, nice: false, ionice: false, timeoutSec: null })).toBe('echo "a  b"');
  });

  it("a redacted value stays locked", () => {
    const doc = rowsFromLines([{ kind: "comment", text: "# DB_PASSWORD=[REDACTED]" }], true);
    expect(doc.rows[0].locked).toBe(true);
  });
});

describe("the 3.x rebuild (no lines[])", () => {
  it("rebuilds env lines then jobs, with the warning", () => {
    const source = {
      kind: "crontab",
      owner: "zk",
      hash: "abc",
      entries: [
        { id: "a", line: "0 3 * * * /home/user/bin/x", schedule: "0 3 * * *", command: "/home/user/bin/x", disabled: false, nextRuns: [] },
      ],
      envLines: [{ name: "SHELL", value: "/bin/bash" }],
    } as unknown as CrontabSource;
    const { doc, warning } = rowsFromLegacy(source);
    expect(serialize(doc)).toBe("SHELL=/bin/bash\n0 3 * * * /home/user/bin/x\n");
    expect(warning).toMatch(/3\.x agent/);
  });
});
