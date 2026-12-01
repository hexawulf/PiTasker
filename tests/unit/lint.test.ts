// The Builder's lint (client/src/lib/lint.ts, 4.0 B4): one test per rule in
// the plan's list, each with the case it must NOT flag. Warnings only.
import { describe, expect, it } from "vitest";
import type { ScriptInfo } from "@shared/fleet";
import { newRow, rowKindOf, type BuilderDoc, type RowKind } from "@/lib/builder";
import { commandScript, findScript, hasUnescapedPercent, lintDoc, logTargets, looksSecret, mayOverlap, pileUps, scheduleFields } from "@/lib/lint";

const doc = (text: string): BuilderDoc => ({ rows: text.split("\n").map((t) => newRow(rowKindOf(t) as RowKind, t)), trailingNewline: true });
const codes = (text: string, scripts: ScriptInfo[] = []) => lintDoc(doc(text), scripts).map((l) => `${l.line}:${l.code}`);
const LOG = ">> ~/logs/x.log 2>&1";
const script = (path: string, s: Partial<ScriptInfo> = {}): ScriptInfo => ({ path, exists: true, inBin: true, tracked: true, dirty: false, ...s });

describe("which script a command runs", () => {
  it("skips cd, VAR=value and wrappers (incl. flock's lock and kuma's slug)", () => {
    expect(commandScript("/home/user/bin/a.sh --x")).toBe("/home/user/bin/a.sh");
    expect(commandScript("cd /tmp && FOO=1 nice -n 10 timeout 300 flock -n /tmp/l kuma-push-run.sh slug -- ~/bin/b.sh")).toBe("~/bin/b.sh");
    expect(commandScript("bash $HOME/bin/c.sh")).toBe("$HOME/bin/c.sh");
    expect(commandScript("curl -fsS https://x")).toBeNull();
  });

  it("finds the snapshot's info: absolute by path, ~/ only when exactly one home script matches", () => {
    const s = [script("/home/user/bin/a.sh"), script("/root/bin/r.sh")];
    expect(findScript("/home/user/bin/a.sh", s)?.path).toBe("/home/user/bin/a.sh");
    expect(findScript("~/bin/a.sh", s)?.path).toBe("/home/user/bin/a.sh");
    expect(findScript("~/bin/unknown.sh", s)).toBeNull();
    const two = [script("/home/user/bin/a.sh"), script("/home/other/bin/a.sh")];
    expect(findScript("~/bin/a.sh", two)).toBeNull(); // ambiguous: no guess
  });

  it("with the crontab owner, ~/ resolves in that owner's home only (4.0.2)", () => {
    const two = [script("/home/user/bin/a.sh"), script("/home/other/bin/a.sh", { dirty: true }), script("/root/bin/a.sh", { tracked: false })];
    expect(findScript("~/bin/a.sh", two, "user")?.path).toBe("/home/user/bin/a.sh");
    expect(findScript("$HOME/bin/a.sh", two, "other")?.path).toBe("/home/other/bin/a.sh");
    expect(findScript("~/bin/a.sh", two, "root")?.path).toBe("/root/bin/a.sh");
    // the owner's home has no such script: no lint, even when another home has one
    expect(findScript("~/bin/a.sh", [script("/home/other/bin/a.sh")], "user")).toBeNull();
    // absolute paths ignore the owner
    expect(findScript("/home/other/bin/a.sh", two, "user")?.path).toBe("/home/other/bin/a.sh");
    // lintDoc passes the owner through
    expect(lintDoc(doc(`0 1 * * * ~/bin/a.sh ${LOG}`), two, undefined, "other").map((l) => l.code)).toEqual(["script-dirty"]);
    expect(lintDoc(doc(`0 1 * * * ~/bin/a.sh ${LOG}`), two, undefined, "user")).toEqual([]);
  });
});

describe("lint rules (the plan's list)", () => {
  it("script missing / outside ~/bin / not in bin.git / uncommitted — from the snapshot's script info", () => {
    expect(codes(`0 1 * * * /home/user/bin/a.sh ${LOG}`, [script("/home/user/bin/a.sh", { exists: false })])).toEqual(["1:script-missing"]);
    expect(codes(`0 1 * * * /home/user/tools/a.sh ${LOG}`, [script("/home/user/tools/a.sh", { inBin: false, tracked: null, dirty: null })])).toEqual(["1:script-outside-bin"]);
    expect(codes(`0 1 * * * ~/bin/a.sh ${LOG}`, [script("/home/user/bin/a.sh", { tracked: false })])).toEqual(["1:script-untracked"]);
    expect(codes(`0 1 * * * ~/bin/a.sh ${LOG}`, [script("/home/user/bin/a.sh", { dirty: true })])).toEqual(["1:script-dirty"]);
    // committed and clean, or not in the snapshot at all: nothing
    expect(codes(`0 1 * * * ~/bin/a.sh ${LOG}`, [script("/home/user/bin/a.sh")])).toEqual([]);
    expect(codes(`0 1 * * * ~/bin/new.sh ${LOG}`, [])).toEqual([]);
    // a system program outside any home is not a bin.git matter
    expect(codes(`0 1 * * * /usr/bin/true ${LOG}`, [script("/usr/bin/true", { inBin: false, tracked: null, dirty: null })])).toEqual([]);
  });

  it("an unescaped % (cron makes it a newline); \\% is fine", () => {
    expect(hasUnescapedPercent("date +%F")).toBe(true);
    expect(hasUnescapedPercent("date +\\%F")).toBe(false);
    expect(codes(`0 1 * * * /bin/x $(date +%F) ${LOG}`)).toEqual(["1:percent"]);
    expect(codes(`0 1 * * * /bin/x $(date +\\%F) ${LOG}`)).toEqual([]);
  });

  it("no log redirect, or a log outside ~/logs/ (2>&1 alone is not a log)", () => {
    expect(logTargets("x >> ~/logs/a.log 2>&1")).toEqual(["~/logs/a.log"]);
    expect(logTargets("x 2>&1")).toEqual([]);
    expect(logTargets("x &>/tmp/a.log")).toEqual(["/tmp/a.log"]);
    expect(codes("0 1 * * * /bin/x")).toEqual(["1:no-log"]);
    expect(codes("0 1 * * * /bin/x 2>&1")).toEqual(["1:no-log"]);
    expect(codes("0 1 * * * /bin/x > /tmp/x.log 2>&1")).toEqual(["1:log-not-in-logs"]);
    expect(codes("0 1 * * * /bin/x >/dev/null 2>&1")).toEqual(["1:log-not-in-logs"]);
    for (const ok of ["~/logs/x.log", "$HOME/logs/x.log", "/home/user/logs/x.log", "/root/logs/x.log"]) expect(codes(`0 1 * * * /bin/x >> ${ok} 2>&1`)).toEqual([]);
  });

  it("@reboot", () => {
    expect(codes(`@reboot /bin/x ${LOG}`)).toEqual(["1:reboot"]);
    expect(codes(`@daily /bin/x ${LOG}`)).toEqual([]);
  });

  it("duplicate lines (whitespace-insensitive), flagged on the later one", () => {
    expect(codes(`0 1 * * * /bin/x ${LOG}\n0  1 * * *   /bin/x ${LOG}`)).toEqual(["2:duplicate"]);
    expect(codes(`0 1 * * * /bin/x ${LOG}\n0 2 * * * /bin/x ${LOG}`)).toEqual([]);
  });

  it("the same script at overlapping times without flock", () => {
    expect(codes(`*/5 * * * * ~/bin/s.sh ${LOG}\n0 * * * * ~/bin/s.sh --full ${LOG}`)).toEqual(["2:overlap-no-flock"]);
    // both under flock: fine
    expect(codes(`*/5 * * * * flock -n /tmp/s ~/bin/s.sh ${LOG}\n0 * * * * flock -n /tmp/s ~/bin/s.sh --full ${LOG}`)).toEqual([]);
    // never the same minute: fine
    expect(codes(`5 * * * * ~/bin/s.sh ${LOG}\n10 * * * * ~/bin/s.sh --full ${LOG}`)).toEqual([]);
    // different scripts: fine
    expect(codes(`*/5 * * * * ~/bin/a.sh ${LOG}\n0 * * * * ~/bin/b.sh ${LOG}`)).toEqual([]);
  });

  it("overlap reads cron's day fields: disjoint day-of-month (or weekday) lists never meet", () => {
    const f = (s: string) => scheduleFields(s)!;
    expect(mayOverlap(f("0 3 1 * *"), f("0 3 15 * *"))).toBe(false);
    expect(mayOverlap(f("0 3 * * 1"), f("0 3 * * 2"))).toBe(false);
    expect(mayOverlap(f("0 3 1 * *"), f("0 3 * * 1"))).toBe(true); // the 1st can be a Monday
    expect(mayOverlap(f("0 3 * 1 *"), f("0 3 * 2 *"))).toBe(false);
  });

  it("a secret-looking value (env row or job line); a file path or $VAR is not one", () => {
    expect(looksSecret("API_TOKEN=abc123")).toBe(true);
    expect(looksSecret("x --password hunter2")).toBe(true);
    expect(looksSecret("curl -H 'Authorization: Bearer x'")).toBe(true);
    expect(looksSecret("x [REDACTED]")).toBe(true);
    expect(looksSecret("API_TOKEN=$(cat ~/.secrets/t)")).toBe(false);
    expect(looksSecret("API_KEY_FILE=/home/user/.k")).toBe(false);
    expect(looksSecret("PATH=/usr/bin:/bin")).toBe(false);
    expect(codes("API_TOKEN=abc123")).toEqual(["1:secret"]);
    expect(codes(`0 1 * * * DB_PASSWORD=x /bin/x ${LOG}`)).toEqual(["1:secret"]);
    expect(codes(`0 1 * * * /bin/x --config ~/.x ${LOG}`)).toEqual([]);
  });

  it("secret names: a bare secret word counts, a word glued to another does not (4.0.2)", () => {
    for (const t of ["PASSWORD=x", "TOKEN=abc", "export SECRET=s", "APIKEY=k", "MY_API_KEY=k", "db_pass=x", "x; GITHUB_TOKEN=t /bin/x"]) expect(looksSecret(t)).toBe(true);
    for (const t of ["MONKEY=1", "TURKEY=2", "PASSAGE=3", "BYPASS=1", "KEYBOARD=us", "TOKEN_FILE=x", "PASSWORD=$(cat ~/.p)", "TOKEN=~/.t"]) expect(looksSecret(t)).toBe(false);
    expect(codes("PASSWORD=hunter2")).toEqual(["1:secret"]);
    expect(codes("MONKEY=1")).toEqual([]);
  });

  it("more than 3 jobs in the same minute: one warning per set of jobs, never one per minute", () => {
    const four = [1, 2, 3, 4].map((n) => `0 3 * * * /bin/j${n} ${LOG}`).join("\n");
    expect(codes(four)).toEqual(["1:pile-up"]);
    expect(lintDoc(doc(four), [])[0].message).toBe("4 jobs fire in the same minute at 03:00 (lines 1, 2, 3, 4)");
    const three = [1, 2, 3].map((n) => `0 3 * * * /bin/j${n} ${LOG}`).join("\n");
    expect(codes(three)).toEqual([]);
    // an every-minute job and three every-5-minute jobs: 288 minutes, ONE warning
    const busy = [`* * * * * /bin/a ${LOG}`, ...[1, 2, 3].map((n) => `*/5 * * * * /bin/b${n} ${LOG}`)].join("\n");
    const pile = lintDoc(doc(busy), []).filter((l) => l.code === "pile-up");
    expect(pile).toHaveLength(1);
    expect(pile[0].message).toBe("4 jobs fire in the same minute 288 times a day, first at 00:00 (lines 1, 2, 3, 4)");
    expect(pileUps([{ line: 1, fields: scheduleFields("* * * * *") }], 0)).toHaveLength(1440);
  });

  it("disabled jobs, comments and blank rows get no advice; lint never touches the text", () => {
    const text = `# 0 1 * * * /bin/x\n# a comment with 50%\n\n0 1 * * * /bin/y ${LOG}`;
    const d = doc(text);
    expect(lintDoc(d, [])).toEqual([]);
    expect(d.rows.map((r) => r.text).join("\n")).toBe(text);
  });
});
