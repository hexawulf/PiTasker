// The Builder's lint (4.0 B4): advice on the generated crontab. Warnings
// only — lint never blocks output (the plan: "the useful half of Invariant W
// from P4 survives as advice"). Pure functions over the rows' TEXT, so the
// same doc always gives the same warnings.
import { parseCron, type ParsedCron } from "@shared/cron";
import type { ScriptInfo } from "@shared/fleet";
import { parseJobLine, readToggles, REDACTED_MARK, type BuilderDoc } from "@/lib/builder";

export type LintCode = "script-missing" | "script-outside-bin" | "script-untracked" | "script-dirty" | "percent" | "no-log" | "log-not-in-logs" | "reboot" | "duplicate" | "overlap-no-flock" | "secret" | "pile-up";

/** One warning; `line` is the 1-based row number (the preview's numbering). */
export type Lint = { line: number; code: LintCode; message: string };

/** More jobs than this in the same minute is a pile-up (lint + timeline). */
export const PILE_UP = 3;

// ─── which script a command runs (the collector's scriptPath, browser-side) ─

const WRAPPERS = new Set(["bash", "sh", "zsh", "dash", "python", "python3", "node", "perl", "env", "nice", "ionice", "flock", "timeout", "nohup", "chronic", "kuma-push-run.sh"]);
const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** The script a command runs: the first word after `cd …&&`, VAR=value and
 * wrappers, when it is a path (absolute, ~/, $HOME/). Bare programs → null. */
export function commandScript(command: string): string | null {
  let c = command.trim();
  for (let i = 0; i < 3; i++) {
    const m = /^cd\s+("[^"]*"|'[^']*'|\S+)\s*(&&|;)\s*/.exec(c);
    if (!m) break;
    c = c.slice(m[0].length);
  }
  const words = c.split(/\s+/);
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    const base = basename(w.replace(/^["']|["']$/g, ""));
    if (WRAPPERS.has(base)) {
      i++;
      while (i < words.length && (words[i].startsWith("-") || /^\d+[smhd]?$/.test(words[i]))) i++;
      if ((base === "flock" || base === "kuma-push-run.sh") && i < words.length - 1) i++; // the lock file / the slug
      if (words[i] === "--") i++;
      continue;
    }
    break;
  }
  const w = (words[i] ?? "").replace(/^["']|["']$/g, "").replace(/[;&|)]+$/, "");
  return w.startsWith("/") || /^(~|\$HOME|\$\{HOME\})\//.test(w) ? w : null;
}

/** The snapshot's info for the script a command runs: an absolute path by
 * itself. A ~/ path resolves in the crontab owner's home when the owner is
 * known (root → /root, otherwise /home/<owner>; 4.0.2), else by the one known
 * script under some home that ends with it. Unknown (not in the snapshot) →
 * null: no script lint, never a guess. */
export function findScript(command: string, scripts: ScriptInfo[], owner?: string): ScriptInfo | null {
  const p = commandScript(command);
  if (!p) return null;
  if (p.startsWith("/")) return scripts.find((s) => s.path === p) ?? null;
  const rel = p.replace(/^(~|\$HOME|\$\{HOME\})\//, "");
  if (owner && /^[a-z_][a-z0-9_-]*$/.test(owner)) {
    const home = owner === "root" ? "/root" : `/home/${owner}`;
    return scripts.find((s) => s.path === `${home}/${rel}`) ?? null;
  }
  const hits = scripts.filter((s) => /^\/(home\/[^/]+|root)\//.test(s.path) && s.path.endsWith(`/${rel}`) && s.path.split("/").length === rel.split("/").length + (s.path.startsWith("/root/") ? 2 : 3));
  return hits.length === 1 ? hits[0] : null;
}

// ─── schedule overlap ──────────────────────────────────────────────────────

type Fields = { minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean };

function fieldsOf(p: ParsedCron): Fields | null {
  if (!p.ok || !p.fields) return null;
  const [mi, h, dom, mo, dow] = p.fields;
  return { minute: mi.values, hour: h.values, dom: dom.values, month: mo.values, dow: dow.values, domStar: dom.star, dowStar: dow.star };
}

/** The 5-field schedule of a job's schedule text (macros expanded); @reboot → null. */
export function scheduleFields(schedule: string): Fields | null {
  return fieldsOf(parseCron(schedule));
}

const meets = (a: Set<number>, b: Set<number>) => [...a].some((v) => b.has(v));

/** Can the two schedules fire in the same minute? Exact for minute, hour and
 * month; for the days it says yes unless both pin only day-of-month (or only
 * day-of-week) to disjoint sets — cron ORs the two day fields. */
export function mayOverlap(a: Fields, b: Fields): boolean {
  if (!meets(a.minute, b.minute) || !meets(a.hour, b.hour) || !meets(a.month, b.month)) return false;
  const onlyDom = (f: Fields) => !f.domStar && f.dowStar;
  const onlyDow = (f: Fields) => f.domStar && !f.dowStar;
  if (onlyDom(a) && onlyDom(b)) return meets(a.dom, b.dom);
  if (onlyDow(a) && onlyDow(b)) return meets(a.dow, b.dow);
  return true;
}

// ─── the rules ─────────────────────────────────────────────────────────────

/** `%` not preceded by a backslash: cron turns it into a newline (and feeds
 * the rest to stdin) — a classic silent breakage. */
export const hasUnescapedPercent = (command: string) => /(^|[^\\])%/.test(command);

/** The command's output target(s): `>> f`, `> f`, `&> f` (not `2>&1`). */
export function logTargets(command: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[^0-9&>])(?:&>>?|1?>>?)\s*([^\s;&|]+)/g;
  for (let m = re.exec(command); m; m = re.exec(command)) if (!m[1].startsWith("&")) out.push(m[1]);
  return out;
}

const inLogs = (target: string) => /^(~|\$HOME|\$\{HOME\}|\/home\/[^/]+|\/root)\/logs\//.test(target);

/** A secret-looking VALUE in a line (not the name of a file that holds one):
 * NAME=value or --flag value where the name is a secret word or ends in
 * `_<word>` (or API[_]KEY), or an Authorization header. A word glued to the
 * end of another (MONKEY) is not a secret name (4.0.2). [REDACTED] counts
 * too: the node holds a secret there. Lint only — the redactor has its own,
 * stricter rules. */
const SECRET_WORDS = "KEY|TOKEN|SECRET|PASS|PASSWORD|PASSWD|AUTH|CREDENTIAL|CREDENTIALS|COOKIE|WEBHOOK";
const SECRET_NAME = new RegExp(`^(?:[A-Za-z0-9_]*_)?(?:API_?KEY|${SECRET_WORDS})$`, "i");
const ASSIGN = /(?:^|[\s;'"])(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?!["']?(?:\$|\/|~))(\S+)/g;
const secretAssign = (text: string) => [...text.matchAll(ASSIGN)].some((m) => SECRET_NAME.test(m[1]));
const SECRET_FLAG = /--(?:password|passwd|token|api-key|apikey|secret|auth)(?:=|\s+)(?!["']?(?:\$|\/|~))\S+/i;
const SECRET_HEADER = /authorization:\s*\S+/i;
export const looksSecret = (text: string) => text.includes(REDACTED_MARK) || secretAssign(text) || SECRET_FLAG.test(text) || SECRET_HEADER.test(text);

/** Every warning for a doc. `scripts` is the node's snapshot script info;
 * `owner` (the crontab's owner) resolves ~/ script paths in that home. */
export function lintDoc(doc: BuilderDoc, scripts: ScriptInfo[], pileUp = PILE_UP, owner?: string): Lint[] {
  const out: Lint[] = [];
  const jobs: { line: number; command: string; fields: Fields | null; script: string | null; flock: boolean; key: string }[] = [];
  const seen = new Map<string, number>();

  doc.rows.forEach((row, i) => {
    const line = i + 1;
    const text = row.text.replace(/\r$/, "");
    if (row.kind === "env") {
      if (looksSecret(text)) out.push({ line, code: "secret", message: "a secret-looking value: put it in a file the script sources, not in the crontab" });
      return;
    }
    if (row.kind !== "job") return;
    const parts = parseJobLine(text);
    if (!parts || parts.prefix !== "") return; // a disabled job does not run: no advice
    const command = parts.command;

    const sc = findScript(command, scripts, owner);
    if (sc) {
      if (!sc.exists) out.push({ line, code: "script-missing", message: `the script is missing on the node: ${sc.path}` });
      else if (!sc.inBin && /^\/(home\/[^/]+|root)\//.test(sc.path)) out.push({ line, code: "script-outside-bin", message: "the script is outside ~/bin, so not in bin.git (commit it before the job goes live)" });
      else if (sc.tracked === false) out.push({ line, code: "script-untracked", message: "the script is not committed to bin.git (commit it before the job goes live)" });
      else if (sc.dirty) out.push({ line, code: "script-dirty", message: "the script has uncommitted changes in bin.git" });
    }
    if (hasUnescapedPercent(command)) out.push({ line, code: "percent", message: "an unescaped % — cron turns it into a newline; write \\%" });
    const targets = logTargets(command);
    if (targets.length === 0) out.push({ line, code: "no-log", message: "no log redirect: add >> ~/logs/<name>.log 2>&1" });
    else if (!targets.some(inLogs)) out.push({ line, code: "log-not-in-logs", message: `the log is not under ~/logs/: ${targets[0]}` });
    if (parts.schedule === "@reboot") out.push({ line, code: "reboot", message: "@reboot runs only at boot — a missed boot is a missed run" });
    if (looksSecret(text)) out.push({ line, code: "secret", message: "a secret-looking value: put it in a file the script sources, not in the crontab" });

    const key = `${parts.schedule.replace(/\s+/g, " ")} ${command.replace(/\s+/g, " ").trim()}`;
    const first = seen.get(key);
    if (first !== undefined) out.push({ line, code: "duplicate", message: `the same line as line ${first}` });
    else seen.set(key, line);

    jobs.push({ line, command, fields: scheduleFields(parts.schedule), script: commandScript(command), flock: readToggles(command).toggles.flock !== null || /(^|\s)flock\s/.test(command), key });
  });

  // the same script at overlapping times, not both under flock
  for (let a = 0; a < jobs.length; a++) {
    for (let b = a + 1; b < jobs.length; b++) {
      const x = jobs[a];
      const y = jobs[b];
      if (!x.script || x.script !== y.script || x.key === y.key || !x.fields || !y.fields) continue;
      if (x.flock && y.flock) continue;
      if (mayOverlap(x.fields, y.fields)) out.push({ line: y.line, code: "overlap-no-flock", message: `runs the same script as line ${x.line} at overlapping times without flock` });
    }
  }

  // pile-ups: more than `pileUp` jobs in one minute of the day — one warning
  // per set of jobs (an every-minute job must not give 1440 warnings)
  const bySet = new Map<string, { lines: number[]; minutes: number[] }>();
  for (const p of pileUps(jobs.map((j) => ({ line: j.line, fields: j.fields })), pileUp)) {
    const k = p.lines.join(",");
    const g = bySet.get(k) ?? { lines: p.lines, minutes: [] };
    g.minutes.push(p.minute);
    bySet.set(k, g);
  }
  for (const g of bySet.values()) {
    const when = g.minutes.length === 1 ? `at ${hhmm(g.minutes[0])}` : `${g.minutes.length} times a day, first at ${hhmm(g.minutes[0])}`;
    out.push({ line: g.lines[0], code: "pile-up", message: `${g.lines.length} jobs fire in the same minute ${when} (lines ${g.lines.join(", ")})` });
  }
  return out.sort((a, b) => a.line - b.line);
}

export const hhmm = (minuteOfDay: number) => `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;

/** The minutes of a day a schedule fires in (its hour × minute fields; the
 * day fields only say WHICH days). */
export function minutesOfDay(f: Fields): number[] {
  const out: number[] = [];
  for (const h of [...f.hour].sort((a, b) => a - b)) for (const m of [...f.minute].sort((a, b) => a - b)) out.push(h * 60 + m);
  return out;
}

/** Does the schedule fire on every day (no day-of-month, month or weekday limit)? */
export const everyDay = (f: Fields) => f.domStar && f.dowStar && f.month.size === 12;

/** Minutes of the day where more than `limit` jobs fire (as if every job ran
 * that day — the worst case), with the jobs' line numbers. */
export function pileUps(jobs: { line: number; fields: Fields | null }[], limit = PILE_UP): { minute: number; lines: number[] }[] {
  const at = new Map<number, number[]>();
  for (const j of jobs) {
    if (!j.fields) continue;
    for (const m of minutesOfDay(j.fields)) at.set(m, [...(at.get(m) ?? []), j.line]);
  }
  return [...at.entries()]
    .filter(([, lines]) => lines.length > limit)
    .sort(([a], [b]) => a - b)
    .map(([minute, lines]) => ({ minute, lines }));
}
