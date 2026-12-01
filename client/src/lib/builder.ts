// The Crontab Builder's document model (4.0): a crontab is an ordered list of
// rows (job / env / comment / blank), each carrying its line as written. The
// file round-trips BYTE FOR BYTE as long as a row is not edited: serialize
// just joins the texts. Editing a job row rewrites only the schedule and
// command parts the user changed.
//
// Loading: a 4.0 agent sends `lines[]` + `trailingNewline` (byte-exact); a 3.x
// agent only `envLines` + `entries` — those are rebuilt WITHOUT comments and
// blanks (the UI warns, and full-file output stays off for them until the
// agent is updated; that restriction lives in B3).
//
// Secrets: a row whose text contains [REDACTED] is LOCKED (read-only): the
// hub never has the real value, so any edit would drop it. Locked rows are
// never rebuilt from anything.
import { parseCron } from "@shared/cron";
import { nameForJob } from "@shared/name";
import type { CrontabSource, SourceLine } from "@shared/fleet";

export const REDACTED_MARK = "[REDACTED]";

export type RowKind = "job" | "env" | "comment" | "blank";

export type BuilderRow = {
  id: number;
  kind: RowKind;
  /** The line as written (redacted when it left a node). */
  text: string;
  /** Contains [REDACTED]: read-only (the hub never has the real value). */
  locked: boolean;
  /** The text the row was loaded with (not saved): an edit that undoes itself restores it byte for byte. */
  original?: string;
};

export type BuilderDoc = { rows: BuilderRow[]; trailingNewline: boolean };

let nextId = 1;

/** Rows from a 4.0 snapshot's lines[] — byte-exact. */
export function rowsFromLines(lines: SourceLine[], trailingNewline: boolean): BuilderDoc {
  return {
    rows: lines.map((l) => ({ id: nextId++, kind: l.kind, text: l.text, original: l.text, locked: l.text.includes(REDACTED_MARK) })),
    trailingNewline,
  };
}

/** A page-created row (add, duplicate): ids never collide with rowsFromLines. */
export function newRow(kind: RowKind, text: string): BuilderRow {
  return { id: nextId++, kind, text, locked: text.includes(REDACTED_MARK) };
}

/** Rows from a saved draft's lines[] (the hub stored them without ids). */
export function rowsFromDraft(lines: { kind: RowKind; text: string }[], trailingNewline: boolean): BuilderDoc {
  return {
    rows: lines.map((l) => ({ id: nextId++, kind: l.kind, text: l.text, original: l.text, locked: l.text.includes(REDACTED_MARK) })),
    trailingNewline,
  };
}

/** Rows from a 3.x snapshot (envLines + entries): comments and blanks are gone. */
export function rowsFromLegacy(source: CrontabSource): { doc: BuilderDoc; warning: string } {
  const env = (source.envLines ?? []).map((l) => `${l.name}=${l.value}`);
  const jobs = source.entries.map((e) => e.line);
  const texts = [...env, ...jobs];
  return {
    doc: {
      rows: texts.map((t) => ({ id: nextId++, kind: t.includes("=") && !/^\S+\s+\S/.test(t) ? "env" : "job", text: t, original: t, locked: t.includes(REDACTED_MARK) })),
      trailingNewline: true,
    },
    warning: "This node runs a 3.x agent: comments and blank lines are not shown (the order of env lines and jobs is rebuilt). Update the agent to 4.0 for a byte-exact view.",
  };
}

/** The file text a doc serialises to — byte-identical to the input when unchanged. */
export function serialize(doc: BuilderDoc): string {
  const body = doc.rows.map((r) => r.text).join("\n");
  return doc.rows.length === 0 ? (doc.trailingNewline ? "\n" : "") : body + (doc.trailingNewline ? "\n" : "");
}

/** A job line split into schedule + command (the disabled `#` stays with the schedule). */
export type JobParts = { prefix: string; schedule: string; command: string };

/** `15 7 * * * /bin/x` → { prefix: "", schedule: "15 7 * * *", command: "/bin/x" };
 *  `# 15 7 * * * /bin/x` keeps the `# ` in prefix (a disabled job);
 *  `# DISABLED …: 15 7 * * * /bin/x` keeps the whole marker; `@daily x` → schedule "@daily". */
export function parseJobLine(text: string): JobParts | null {
  const t = text.replace(/\r$/, "");
  const head = /^(#\s*DISABLED\b[^:]*:\s*|#\s?)/.exec(t);
  const prefix = head ? head[0] : "";
  const rest = t.slice(prefix.length);
  // exactly five tokens, or one @macro — and it must parse as a schedule
  const m = /^(@\w+|\S+(?:\s+\S+){4})(?:\s+|$)(.*)$/.exec(rest);
  if (!m || !parseCron(m[1]).ok) return null;
  return { prefix, schedule: m[1], command: m[2] };
}

/** Rebuild a job line from its parts (single spaces; an edit, not a no-op). */
export function jobLine(parts: JobParts): string {
  return `${parts.prefix}${parts.schedule} ${parts.command}`.trimEnd();
}

/** A schedule that can go into a job line: a @macro or exactly five fields, and it parses. */
export function isLineSchedule(expr: string): boolean {
  const t = expr.trim();
  if (!t || !parseCron(t).ok) return false;
  return t.startsWith("@") ? !/\s/.test(t) : t.split(/\s+/).length === 5;
}

const LAYOUT_RE = /^(#\s*DISABLED\b[^:]*:\s*|#\s?)?(?:(@\w+)|(\S+)(\s+)(\S+)(\s+)(\S+)(\s+)(\S+)(\s+)(\S+))(\s*)(.*)$/s;

/**
 * Edit a job line's schedule and/or command and keep everything else as
 * written: the separators between the five fields (aligned or tab-separated
 * crontabs), the gap before the command, trailing whitespace and a CRLF line's
 * `\r` (B2 review r4 M1). A five-field schedule replacing a five-field one
 * keeps the old separators field by field; a macro or a change of shape is
 * written single-spaced. Returns null when the text is not a job line.
 */
export function editJobLine(text: string, change: { schedule?: string; command?: string }): string | null {
  const cr = text.endsWith("\r") ? "\r" : "";
  const body = cr ? text.slice(0, -1) : text;
  const m = LAYOUT_RE.exec(body);
  if (!m || !parseJobLine(text)) return null;
  const prefix = m[1] ?? "";
  const oldFields = m[2] ? null : [m[3], m[5], m[7], m[9], m[11]];
  const seps = m[2] ? null : [m[4], m[6], m[8], m[10]];
  let gap = m[12];
  const oldCommand = m[13];
  let schedule = m[2] ?? oldFields!.map((f, i) => f + (seps![i] ?? "")).join("");
  if (change.schedule !== undefined) {
    const t = change.schedule.trim();
    const newFields = t.startsWith("@") ? null : t.split(/\s+/);
    schedule = oldFields && newFields && newFields.length === 5 ? newFields.map((f, i) => f + (seps![i] ?? "")).join("") : t;
  }
  let command = oldCommand;
  if (change.command !== undefined) {
    // keep the trailing whitespace the old command had (it is part of the line)
    const trail = /\s*$/.exec(oldCommand)?.[0] ?? "";
    command = change.command.trimEnd() + (change.command.trim() ? trail : "");
  }
  if (!gap && command) gap = " ";
  if (!command.trim()) gap = "";
  return `${prefix}${schedule}${gap}${command}${cr}`;
}

/**
 * The text a job row gets after an edit: the edited line, or — when the edit
 * undoes itself (same prefix, schedule and command as the row had when it was
 * loaded) — the loaded text exactly, so edit + revert is byte-identical.
 */
export function editedRowText(row: Pick<BuilderRow, "text" | "original">, change: { schedule?: string; command?: string }): string | null {
  const next = editJobLine(row.text, change);
  if (next === null) return null;
  const same = (a: string, b: string) => {
    const pa = parseJobLine(a);
    const pb = parseJobLine(b);
    // whitespace-insensitive: the composer re-spaces what it rewrites (e.g. before ">>", r5 #2)
    const ws = (x: string) => x.trim().split(/\s+/).join(" ");
    return !!pa && !!pb && pa.prefix === pb.prefix && ws(pa.schedule) === ws(pb.schedule) && ws(pa.command) === ws(pb.command);
  };
  return row.original !== undefined && same(next, row.original) ? row.original : next;
}

/** The kind a free-text line has: empty → blank, a job line (also `#`-disabled) → job, NAME=… → env, else comment. */
export function rowKindOf(text: string): RowKind {
  if (!text.replace(/\r$/, "").trim()) return "blank";
  if (parseJobLine(text)) return "job";
  if (/^\s*[A-Za-z_][A-Za-z0-9_]*\s*=/.test(text)) return "env";
  return "comment";
}

/** A job's name: a `# name: X` comment directly above, else nameForJob. */
export function rowName(rows: BuilderRow[], i: number): string {
  const row = rows[i];
  if (row.kind !== "job") return "";
  const prev = rows[i - 1];
  if (prev?.kind === "comment") {
    const m = /^#\s*name:\s*(.+)$/i.exec(prev.text);
    if (m) return m[1].trim().slice(0, 100);
  }
  const parts = parseJobLine(row.text);
  if (!parts) return "job";
  return nameForJob({ command: parts.command, schedule: parts.schedule.replace(/^#\s*/, "") });
}

/** The `# name: X` comment a renamed job gets (written above the line on save). */
export const nameComment = (name: string) => `# name: ${name.replace(/\s+/g, " ").trim().slice(0, 100)}`;

// ─── Command composer toggles (the plan's wrappers) ────────────────────────

export type CommandToggles = {
  logFile: string | null; // >> ~/logs/<name>.log 2>&1  (logFile = the file, ~/logs/…)
  flock: string | null; // flock -n <lock>
  kumaSlug: string | null; // kuma-push-run.sh <slug> --
  nice: boolean;
  ionice: boolean;
  timeoutSec: number | null;
};

// Canonical forms — exactly what applyToggles writes, nothing else. A wrapper
// the builder did not write itself (nice -n 19, timeout 2h, > file, …) is NOT
// recognised: it stays in the base command, untouched, so a composer edit can
// never silently rewrite a part the user did not change.
const REDIRECT_RE = /\s*>> (\S+) 2>&1$/;
const FLOCK_RE = /^flock -n (\S+) /;
const KUMA_RE = /^kuma-push-run\.sh (\S+) -- /;
const NICE_RE = /^nice -n 10 /;
const IONICE_RE = /^ionice -c2 /;
const TIMEOUT_RE = /^timeout (\d+) /;

/** Read the toggles out of a command (only the forms applyToggles writes; anything else stays put). */
export function readToggles(command: string): { toggles: CommandToggles; base: string } {
  let rest = command;
  const t: CommandToggles = { logFile: null, flock: null, kumaSlug: null, nice: false, ionice: false, timeoutSec: null };
  const redirect = REDIRECT_RE.exec(rest);
  if (redirect) {
    t.logFile = redirect[1];
    rest = rest.slice(0, redirect.index);
  }
  const timeout = TIMEOUT_RE.exec(rest);
  if (timeout) {
    t.timeoutSec = Number.parseInt(timeout[1], 10);
    rest = rest.slice(timeout[0].length);
  }
  const ionice = IONICE_RE.exec(rest);
  if (ionice) {
    t.ionice = true;
    rest = rest.slice(ionice[0].length);
  }
  const nice = NICE_RE.exec(rest);
  if (nice) {
    t.nice = true;
    rest = rest.slice(nice[0].length);
  }
  const kuma = KUMA_RE.exec(rest);
  if (kuma) {
    t.kumaSlug = kuma[1];
    rest = rest.slice(kuma[0].length);
  }
  const flock = FLOCK_RE.exec(rest);
  if (flock) {
    t.flock = flock[1];
    rest = rest.slice(flock[0].length);
  }
  return { toggles: t, base: rest.trim() };
}

/** Write the toggles back onto a command (the order: timeout > ionice > nice > kuma > flock > base > redirect). */
export function applyToggles(base: string, t: CommandToggles): string {
  let out = base.trim();
  if (t.flock) out = `flock -n ${t.flock} ${out}`;
  if (t.kumaSlug) out = `kuma-push-run.sh ${t.kumaSlug} -- ${out}`;
  if (t.nice) out = `nice -n 10 ${out}`;
  if (t.ionice) out = `ionice -c2 ${out}`;
  if (t.timeoutSec !== null) out = `timeout ${t.timeoutSec} ${out}`;
  if (t.logFile) out = `${out} >> ${t.logFile} 2>&1`;
  return out.trim();
}

/** The default log file for a job name (~/logs/<slug>.log). */
export const defaultLogFile = (name: string) => {
  const slug = (name || "job").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "job";
  return `~/logs/${slug}.log`;
};
