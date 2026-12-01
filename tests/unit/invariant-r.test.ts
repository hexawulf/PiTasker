// Invariant R (4.0): nothing in server/ writes a crontab, imports node-cron or
// runs a job command. These guards fail when a change reintroduces any of it:
//   1. static scan — child_process is imported only by the read-only exec
//      helper (server/fleet/tools.ts), and no server module mentions
//      node-cron; node-cron is absent from package.json;
//   2. the helper's own allowlist — crontab may only be called with ["-l"],
//      systemctl only list-timers, git only read subcommands; anything else
//      (including every job-running shape) is refused before a spawn;
//   3. the suite-wide spy (tests/setup/crontab-spy.ts) independently fails any
//      crontab call with other argv anywhere in the unit suite.
// Never weaken or skip these tests to make something pass — that is Stop
// condition 3 of the 4.0 runbook.
import cp from "child_process";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import { READ_ONLY_ARGV, runTool } from "../../server/fleet/tools";
import { spyIsLive } from "../setup/crontab-spy";

const root = path.resolve(__dirname, "..", "..");
const serverDir = path.join(root, "server");

/** Every file under server/ (and its subdirs), excluding nothing: guards must see all of it. */
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("the suite-wide crontab spy (tests/setup/crontab-spy.ts)", () => {
  it("is live in this process and intercepts the default-import child_process calls", () => {
    expect(spyIsLive()).toBe(true); // if this fails, the patch never applied: the guard is dead
    expect(() => cp.execFile("crontab", ["-r"])).toThrow(/Invariant R violated/);
    expect(() => cp.spawn("crontab", ["-"])).toThrow(/Invariant R violated/);
    expect(() => cp.spawnSync("crontab", ["-l", "-u", "root"])).toThrow(/Invariant R violated/);
    expect(() => cp.exec("crontab -e")).toThrow(/Invariant R violated/);
    expect(() => cp.execSync("crontab -r")).toThrow(/Invariant R violated/);
    // a "file" that is really a command line (spawn …, { shell: true })
    expect(() => cp.spawn("crontab -r", { shell: true })).toThrow(/Invariant R violated/);
    expect(() => cp.spawnSync("nice crontab -e", { shell: true })).toThrow(/Invariant R violated/);
    // the only allowed argv passes through to the (fake) binary
    fs.writeFileSync(process.env.FAKE_CRONTAB_FILE!, "# ok\n");
    expect(() => cp.execFile("crontab", ["-l"])).not.toThrow();
    // a non-crontab program is untouched
    expect(() => cp.execFile("/bin/true", [])).not.toThrow();
  });
});

describe("static scan: server/ stays read-only", () => {
  it("the helper uses the child_process DEFAULT import (the spy can only patch that shape)", () => {
    const helper = fs.readFileSync(path.join(serverDir, "fleet", "tools.ts"), "utf8");
    expect(helper).toContain('import cp from "child_process"');
    expect(helper).not.toMatch(/import\s*\{[^}]*\}\s*from\s*["']child_process["']/); // named bindings would silently bypass tests/setup/crontab-spy.ts
  });

  it("child_process is imported only by the read-only exec helper", () => {
    const offenders: string[] = [];
    for (const file of walk(serverDir)) {
      const s = fs.readFileSync(file, "utf8");
      if (/from\s+["']child_process["']|require\(\s*["']child_process["']\s*\)/.test(s) && path.resolve(file) !== path.resolve(serverDir, "fleet", "tools.ts")) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no server module imports or mentions node-cron", () => {
    const offenders: string[] = [];
    for (const file of walk(serverDir)) {
      if (/node-cron/.test(fs.readFileSync(file, "utf8"))) offenders.push(path.relative(root, file));
    }
    expect(offenders).toEqual([]);
  });

  it("node-cron is gone from package.json", () => {
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty("node-cron");
  });

  it("nothing in server/ mentions child_process outside the helper (comments included)", () => {
    const offenders: string[] = [];
    for (const file of walk(serverDir)) {
      if (/child_process|\bspawn(Sync)?\s*\(|\bexecFile(Sync)?\s*\(|\bexecSync\s*\(/.test(fs.readFileSync(file, "utf8"))) {
        offenders.push(path.relative(root, file));
      }
    }
    expect(offenders).toEqual(["server/fleet/tools.ts"]);
  });
});

describe("the read-only exec helper refuses anything but its allowlist", () => {
  it("crontab is only ever called with -l", async () => {
    fs.writeFileSync(process.env.FAKE_CRONTAB_FILE!, "# nothing here\n");
    await expect(runTool("crontab", ["-l"])).resolves.toBe("# nothing here\n");
    for (const bad of [["-"], ["-r"], ["-e"], ["-l", "-u", "root"], [] as string[]]) {
      await expect(runTool("crontab", bad)).rejects.toThrow(/Invariant R/);
    }
  });

  it("no job-running program is allowed at all", async () => {
    for (const name of ["bash", "sh", "zsh", "node", "python", "curl", "wget", "sudo", "su", "tail", "rm", "echo"]) {
      await expect(runTool(name, ["-c", "echo hi"])).rejects.toThrow(/not a read-only tool call/);
    }
  });

  it("systemctl only lists timers; git only reads; timedatectl only shows the zone", async () => {
    expect(READ_ONLY_ARGV.systemctl(["list-timers", "--all"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["--user", "list-timers", "--all", "-o", "json"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["show", "-p", "Id", "--", "logrotate.timer"])).toBe(true);
    // B2 review r7 #5: -M/--machine take a host; without them the parser
    // would mistake the machine name for the subcommand
    expect(READ_ONLY_ARGV.systemctl(["-M", "host-a", "list-timers", "--all"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["--machine", "host-a", "list-timers"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["-M", "host-a", "restart", "cron"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["restart", "cron"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["start", "whatever"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "ls-files"])).toBe(true);
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "status", "--porcelain"])).toBe(true);
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "rev-parse", "HEAD"])).toBe(true);
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "commit", "-m", "x"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "push"])).toBe(false);
    // r4 minor 3: config/exec overrides can make git run a program
    expect(READ_ONLY_ARGV.git(["-ccore.fsmonitor=/tmp/evil", "ls-files"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["-c", "core.fsmonitor=/tmp/evil", "ls-files"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--config-env=core.fsmonitor=EVIL", "status"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--exec-path=/tmp", "rev-parse", "HEAD"])).toBe(false);
    // 4.0.2 (FINAL review minor 1): a flag that takes a value hides it from the
    // subcommand search, so any flag before the subcommand that isn't listed
    // refuses the call (fail closed), whatever it is
    expect(READ_ONLY_ARGV.systemctl(["--message", "show", "reboot"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["--root", "show", "reboot"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["--some-future-flag", "list-timers", "poweroff"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["-q", "show", "reboot"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["--message=x", "list-timers"])).toBe(false);
    expect(READ_ONLY_ARGV.systemctl(["--machine=host-a", "list-timers"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["-M"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--namespace", "status", "commit", "-m", "x"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--namespace=x", "status"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--bare", "status"])).toBe(false);
    expect(READ_ONLY_ARGV.git(["--git-dir=/tmp/x/.git", "rev-parse", "HEAD"])).toBe(true);
    // flags after the read-only subcommand are its own options
    expect(READ_ONLY_ARGV.systemctl(["show", "-p", "Id,TimersCalendar", "--", "a.timer"])).toBe(true);
    // the collector's exact argv still pass
    expect(READ_ONLY_ARGV.git(["--no-optional-locks", "-C", "/tmp/x", "status", "--porcelain=v1", "-z"])).toBe(true);
    expect(READ_ONLY_ARGV.systemctl(["--user", "list-timers", "--all", "-o", "json", "--no-pager"])).toBe(true);
    expect(READ_ONLY_ARGV.timedatectl(["show", "-p", "Timezone", "--value"])).toBe(true);
    expect(READ_ONLY_ARGV.timedatectl(["set-timezone", "UTC"])).toBe(false);
  });

  it("journalctl: queries pass, every mutator is refused (B2 r3 minor 5)", () => {
    expect(READ_ONLY_ARGV.journalctl(["-o", "short-unix", "--since", "-2 days", "-t", "CRON"])).toBe(true);
    for (const m of ["--vacuum-time=1d", "--vacuum-size=1M", "--rotate", "--flush", "--setup-keys", "--sync", "--relinquish-var", "--smart-relinquish-var", "--update-catalog"]) {
      expect(READ_ONLY_ARGV.journalctl(["-o", "short-unix", m])).toBe(false);
    }
  });
});
