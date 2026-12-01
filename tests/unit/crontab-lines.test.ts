// B0 (docs/plans/4.0-crontab-builder.md › Agent change): the ordered line list.
// lines → text must rebuild every fixture byte for byte (comments, blanks, env
// lines, CRON_TZ, a disabled job and a redacted value included), the schema
// caps it at 2000, and 3.x snapshots (no lines) still parse.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { CrontabSourceSchema, SnapshotSchema, type Snapshot } from "@shared/fleet";
import { crontabLines, fitSnapshot, redactedLineText, sourceLines } from "../../server/fleet/collector";
import { parseCrontab } from "../../server/crontab/document";

const FIX = path.join(__dirname, "..", "fixtures");

const FIXTURES = [
  "crontab.curated",
  "crontab.demo",
  "crontab.nonewline",
  "fleet/alpha/crontab",
  "fleet/alpha/root-crontab",
  "fleet/beta/crontab",
  "fleet/gamma/crontab",
] as const;

/** The rebuild the Builder will use: join the texts, add the final newline. */
function rebuild(lines: { text: string }[], trailingNewline: boolean): string {
  if (lines.length === 0) return "";
  return lines.map((l) => l.text).join("\n") + (trailingNewline ? "\n" : "");
}

/** The same text with one redaction pass per line (what a 4.0 agent sends). */
function redactedText(text: string): string {
  const doc = parseCrontab(text);
  return doc.lines.map(redactedLineText).join("\n") + (doc.trailingNewline ? "\n" : "");
}

describe("crontabLines: ordered lines round-trip byte for byte", () => {
  it.each(FIXTURES)("rebuilds %s exactly", (rel) => {
    const text = fs.readFileSync(path.join(FIX, rel), "utf8");
    const { lines, trailingNewline } = crontabLines(text, false);
    expect(rebuild(lines, trailingNewline)).toBe(redactedText(text));
    // independent oracle: every line without [REDACTED] is the raw line, byte for byte
    const raw = text.split("\n");
    if (raw[raw.length - 1] === "") raw.pop();
    expect(lines).toHaveLength(raw.length);
    lines.forEach((l, i) => {
      if (!l.text.includes("[REDACTED]")) expect(l.text).toBe(raw[i]);
    });
    // every input line has exactly one output line
    expect(lines).toHaveLength(text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));
  });

  it("rebuilds fixtures without secrets byte-identically to the raw text", () => {
    for (const rel of ["crontab.curated", "crontab.nonewline"] as const) {
      const text = fs.readFileSync(path.join(FIX, rel), "utf8");
      const { lines, trailingNewline } = crontabLines(text, false);
      expect(rebuild(lines, trailingNewline)).toBe(text);
    }
  });

  it("classifies jobs, env lines, comments, blanks and a disabled job", () => {
    const text = [
      "# a header comment",
      "SHELL=/bin/bash",
      "CRON_TZ=Europe/Berlin",
      "",
      "0 9 * * * /home/user/bin/report",
      "#0 4 * * 0 /home/user/bin/weekly-legacy",
      "# DISABLED 2026-08-01 (moved): */10 * * * * /home/user/bin/old-sync",
      "# just a comment that mentions 5 things",
      "garbage line that parses as nothing",
    ].join("\n");
    const { lines } = crontabLines(text, false);
    expect(lines.map((l) => l.kind)).toEqual([
      "comment",
      "env",
      "env",
      "blank",
      "job",
      "job", // commented-out job: still a job, the text carries the #
      "job", // DISABLED: a disabled job
      "comment",
      "comment", // unparsable: kept verbatim as a comment
    ]);
  });

  it("redacts secrets in the line texts before they leave", () => {
    const text = 'HC_TOKEN=supersecret-token-value\n0 3 * * * API_KEY=abc123def /home/user/bin/backup-db\n';
    const { lines } = crontabLines(text, false);
    expect(JSON.stringify(lines)).not.toContain("supersecret-token-value");
    expect(JSON.stringify(lines)).not.toContain("abc123def");
    expect(lines[0]).toEqual({ kind: "env", text: "HC_TOKEN=[REDACTED]" });
    expect(lines[1].text).toContain("API_KEY=[REDACTED]");
    expect(lines[1].text).toContain("/home/user/bin/backup-db");
  });

  it("redacts a secret-named substitution value too (no lookup allowlist, as 3.x)", () => {
    const text = 'HC_TOKEN="$(cat /home/user/.hc-token)"\n';
    const { lines } = crontabLines(text, false);
    expect(lines[0]).toEqual({ kind: "env", text: "HC_TOKEN=[REDACTED]" });
  });

  it("r3 F1: a key=value secret inside a substitution never leaves in lines[] or entries[]", () => {
    const raw = "0 3 * * * DB_PASSWORD=$(gpg --batch --pinentry-mode loopback --passphrase=hunter2 -d ~/.pw.gpg) /home/user/bin/backup";
    const { lines } = crontabLines(`${raw}\n`, false);
    expect(lines[0].kind).toBe("job");
    expect(lines[0].text).not.toContain("hunter2");
    expect(lines[0].text).toContain("/home/user/bin/backup");
    const quoted = crontabLines(`0 3 * * * DB_PASSWORD="$(gpg --passphrase=hunter2 -d ~/.pw.gpg)" /home/user/bin/backup\n`, false);
    expect(JSON.stringify(quoted.lines)).not.toContain("hunter2");
  });

  it("r3 F2: commented-out secrets and unparsable lines are redacted by name", () => {
    const secrets = ["#db_pass=hunter2", "# HOOK_AUTH = s3cret", "#restic_key=abc", "#slack_webhook=https://hooks.slack.com/services/T0/B0/XXXX", "#0 3 * * * db_pass=hunter2 /home/user/bin/x", "garbage line restic_key=abc"];
    const { lines } = crontabLines(`${secrets.join("\n")}\n`, false);
    expect(lines).toHaveLength(secrets.length);
    const json = JSON.stringify(lines);
    for (const leak of ["hunter2", "s3cret", "=abc", "XXXX"]) expect(json).not.toContain(leak);
    for (const l of lines) expect(l.text).toContain("[REDACTED]");
    // a plain comment is untouched
    expect(crontabLines("# nightly backups\n", false).lines[0]).toEqual({ kind: "comment", text: "# nightly backups" });
  });

  it("redacts a substitution that carries a literal, and one from a non-lookup command", () => {
    const text = 'DB_PASSWORD="$(echo hunter2)"\nAPI_KEY=$(printf abc123def) /home/user/bin/x\n';
    const { lines } = crontabLines(text, false);
    expect(lines[0].text).toContain("DB_PASSWORD=");
    expect(lines[0].text).not.toContain("hunter2");
    expect(lines[1].text).toContain("API_KEY=[REDACTED]");
    expect(lines[1].text).not.toContain("abc123def");
  });

  it("redacts env lines exactly like envLines (name-aware, case-insensitive, spacing tolerant)", () => {
    // every one of these is caught by redactEnv (as envLines always did), where
    // the generic line rules would send the value out unchanged
    const cases: [string, string][] = [
      ["db_pass=hunter2", "db_pass=[REDACTED]"],
      ["HOOK_AUTH = s3cret", "HOOK_AUTH = [REDACTED]"],
      ["slack_webhook=https://hooks.slack.com/services/T0/B0/XXXX", "slack_webhook=[REDACTED]"],
      ["restic_key=abc", "restic_key=[REDACTED]"],
    ];
    for (const [raw, expected] of cases) {
      const { lines } = crontabLines(`${raw}\n`, false);
      expect(lines[0]).toEqual({ kind: "env", text: expected });
    }
    // A6 r5 minor 2: a secret inside a non-secret env value, in lines[] and envLines alike
    expect(crontabLines("NOTIFY_ARGS=hook_auth=s3cret\n", false).lines[0]).toEqual({ kind: "env", text: "NOTIFY_ARGS=hook_auth=[REDACTED]" });
    // a plain env line still round-trips byte-identically
    expect(crontabLines("PATH = /usr/bin:/bin\n", false).lines[0]).toEqual({ kind: "env", text: "PATH = /usr/bin:/bin" });
  });

  it("sourceLines: no lines[] unless it is the whole file (count and length caps)", () => {
    const ok = crontabLines("*/5 * * * * /home/user/bin/poll\n", false);
    expect(sourceLines(ok)).toBe(ok);
    // more than 2000 lines
    const many = crontabLines(`${"*/5 * * * * /home/user/bin/poll\n".repeat(2001)}`, false);
    expect(many.lines).toHaveLength(2001);
    expect(sourceLines(many)).toBeNull();
    // a line longer than the schema's 4000-char cap would be cut off: no lines[] at all
    const long = `0 3 * * * ${"x".repeat(5000)}\n`;
    const cut = crontabLines(long, false);
    expect(cut.lines[0].text.length).toBeGreaterThan(4000);
    expect(sourceLines(cut)).toBeNull();
  });
});

describe("fitSnapshot: lines[] never pushes a snapshot over the hub cap (r3 F3)", () => {
  const snapWith = (n: number): Snapshot => ({
    host: "node",
    tz: "Etc/UTC",
    generatedAt: new Date(0).toISOString(),
    agentVersion: "4.0.0",
    bin: null,
    sources: [
      {
        kind: "crontab",
        owner: "zk",
        hash: "c".repeat(64),
        entries: [],
        lines: Array.from({ length: n }, (_, i) => ({ kind: "job" as const, text: `0 ${i % 24} * * * /home/user/bin/job-${i}` })),
        trailingNewline: true,
      },
    ],
    errors: [],
  });

  it("keeps lines[] when the snapshot fits", () => {
    const snap = snapWith(10);
    expect(fitSnapshot(snap)).toBe(snap);
  });

  it("drops lines[] and trailingNewline from crontab sources when over the cap", () => {
    const snap = snapWith(200);
    const size = Buffer.byteLength(JSON.stringify(snap));
    const fitted = fitSnapshot(snap, size - 1);
    const src = fitted.sources[0] as Record<string, unknown>;
    expect(src.lines).toBeUndefined();
    expect(src.trailingNewline).toBeUndefined();
    expect(src.hash).toBe("c".repeat(64));
    expect(SnapshotSchema.safeParse(fitted).success).toBe(true);
  });
});

describe("CrontabSourceSchema: lines", () => {
  const base = { kind: "crontab" as const, owner: "zk" as const, hash: "a".repeat(64), entries: [] };
  const line = (i: number) => ({ kind: "job" as const, text: `0 ${i} * * * /home/user/bin/x` });

  it("accepts a source with lines and trailingNewline", () => {
    const src = { ...base, lines: [line(1), { kind: "blank", text: "" }, { kind: "comment", text: "# hi" }], trailingNewline: true };
    expect(CrontabSourceSchema.safeParse(src).success).toBe(true);
  });

  it("still accepts a 3.x source without lines (old agents)", () => {
    expect(CrontabSourceSchema.safeParse(base).success).toBe(true);
  });

  it("refuses more than 2000 lines", () => {
    expect(CrontabSourceSchema.safeParse({ ...base, lines: Array.from({ length: 2000 }, (_, i) => line(i)) }).success).toBe(true);
    expect(CrontabSourceSchema.safeParse({ ...base, lines: Array.from({ length: 2001 }, (_, i) => line(i)) }).success).toBe(false);
  });

  it("refuses an unknown line kind", () => {
    expect(CrontabSourceSchema.safeParse({ ...base, lines: [{ kind: "invalid", text: "x" }] }).success).toBe(false);
  });

  it("a full snapshot with lines parses (the hub stores them as they arrive)", () => {
    const snap: Snapshot = SnapshotSchema.parse({
      host: "hub",
      tz: "Etc/UTC",
      generatedAt: new Date().toISOString(),
      agentVersion: "3.1.0",
      bin: null,
      sources: [
        {
          kind: "crontab",
          owner: "zk",
          hash: "b".repeat(64),
          entries: [],
          lines: [
            { kind: "comment", text: "# header" },
            { kind: "env", text: "MAILTO=\"\"" },
            { kind: "job", text: "*/5 * * * * /home/user/bin/poll" },
          ],
          trailingNewline: true,
        },
      ],
      errors: [],
    });
    const zk = snap.sources[0] as { lines?: { kind: string; text: string }[]; trailingNewline?: boolean };
    expect(zk.lines).toHaveLength(3);
    expect(zk.trailingNewline).toBe(true);
  });
});
