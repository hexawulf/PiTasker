// The only way server code runs a program: execFile with a fixed argv (never
// a shell, never a path or argument from a request), a timeout, an output cap
// and the READ_ONLY_ARGV allowlist below (Invariant R). Every child_process
// import in server/ lives here; the guard test in tests/unit/invariant-r.test.ts
// fails if another module imports child_process.
//
// Tests (VITEST / PITASKER_E2E set): systemctl, journalctl, timedatectl and
// crontab must resolve to a file inside PITASKER_FAKE_BIN_DIR (the fakes in
// tests/fakes/), and the fixture paths (PITASKER_ETC_DIR, PITASKER_BIN_DIR,
// PITASKER_ROOT_CRON_SNAPSHOT) must not be the real ones — otherwise the
// collector refuses to run. git is allowed (it only reads the scratch bin repo).
// The DEFAULT import, so the suite-wide crontab spy (tests/setup/crontab-spy.ts)
// can patch module.exports.execFile and be seen by this module: named ESM
// bindings are snapshot at import time and would bypass the spy.
import cp from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

export const testMode = () => Boolean(process.env.VITEST || process.env.PITASKER_E2E);

export type FleetPaths = {
  etcDir: string;
  binDir: string;
  rootSnapshot: string;
  /** The user's home (the parent of binDir): ~ and $HOME in their jobs. */
  homeDir: string;
  user: string;
  uid: number;
};

/** `v` is `dir` or a path inside it. */
function within(v: string, dir: string): boolean {
  const r = path.resolve(v);
  return r === dir || r.startsWith(dir + "/");
}

export function fleetPaths(env: NodeJS.ProcessEnv = process.env): FleetPaths {
  const binDir = env.PITASKER_BIN_DIR || path.join(os.homedir(), "bin");
  const p: FleetPaths = {
    etcDir: env.PITASKER_ETC_DIR || "/etc",
    binDir,
    rootSnapshot: env.PITASKER_ROOT_CRON_SNAPSHOT || "/var/lib/pitasker/root-crontab",
    homeDir: path.dirname(binDir),
    user: os.userInfo().username,
    uid: os.userInfo().uid,
  };
  if (testMode()) {
    const real = [
      ["PITASKER_ETC_DIR", p.etcDir, (v: string) => path.resolve(v) === "/etc"],
      // The real bin dir only (a checkout in the running user's home must still be able to run the E2E fixtures).
      ["PITASKER_BIN_DIR", p.binDir, (v: string) => within(v, path.join(os.userInfo().homedir, "bin"))],
      ["PITASKER_ROOT_CRON_SNAPSHOT", p.rootSnapshot, (v: string) => within(v, "/var/lib/pitasker")],
    ] as const;
    for (const [name, value, isReal] of real) {
      if (!env[name] || isReal(value)) throw new Error(`refusing to read the real ${name} (${value}) in a test: set it to a fixture path`);
    }
  }
  return p;
}

const GUARDED = new Set(["systemctl", "journalctl", "timedatectl", "crontab"]);

function which(name: string): string | null {
  for (const dir of (process.env.PATH || "").split(":")) {
    if (!dir) continue;
    const f = path.join(dir, name);
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return f;
    } catch {
      /* next */
    }
  }
  return null;
}

/** The binary to run for `name`; in tests only the fakes. */
export function toolPath(name: string): string {
  if (!testMode() || !GUARDED.has(name)) return name;
  const fakeDir = process.env.PITASKER_FAKE_BIN_DIR;
  const found = which(name);
  if (!fakeDir || !found || path.dirname(path.resolve(found)) !== path.resolve(fakeDir)) {
    throw new Error(`refusing to run the real ${name} in a test (put the fake from tests/fakes/ first on PATH and set PITASKER_FAKE_BIN_DIR)`);
  }
  if (name === "crontab" && !process.env.FAKE_CRONTAB_FILE) throw new Error("refusing to run crontab in a test without FAKE_CRONTAB_FILE");
  return found;
}

function fakeEnv(): NodeJS.ProcessEnv {
  if (!testMode()) return {};
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("FAKE_")));
}

export class ToolError extends Error {
  constructor(
    message: string,
    public code: number | string | null,
    public stderr: string,
  ) {
    super(message);
  }
}

export type RunOpts = { timeoutMs?: number; maxBytes?: number; env?: NodeJS.ProcessEnv };

/**
 * Invariant R, enforced at the only exec point: every program server code may
 * run, and the only argv it may be given. `crontab` may ONLY list; `systemctl`
 * may only list timers; `git` may only read ls-files/status/rev-parse (the
 * callers prefix their own flags; PRE_FLAGS lists the only flags allowed before
 * the subcommand). Anything else — or a new program — is refused here,
 * before anything is spawned. The guard test in tests/unit/invariant-r.test.ts
 * fails on any server module that imports child_process directly.
 */
/**
 * The only flags allowed BEFORE the subcommand, fail closed (4.0.2; FINAL
 * review minor 1). A flag that takes a separate value hides that value from
 * the subcommand search, so an unknown flag cannot be assumed valueless:
 * `systemctl --message show reboot` would read as `show`. Any flag before the
 * subcommand that is not listed here refuses the call. `--flag=value` is
 * allowed only for a listed value flag. Flags AFTER the subcommand are the
 * read-only subcommand's own options.
 */
const PRE_FLAGS: Record<string, { bare: Set<string>; value: Set<string> }> = {
  // -M/--machine take a host (or user@host): without them the parser would
  // mistake the machine name for the subcommand (B2 review r7 #5)
  systemctl: { bare: new Set(["--user", "--system", "--no-pager", "--all", "-a"]), value: new Set(["-p", "-t", "-H", "--host", "-M", "--machine", "-o", "--output"]) },
  git: { bare: new Set(["--no-optional-locks", "--no-pager", "--literal-pathspecs"]), value: new Set(["-C", "--git-dir", "--work-tree"]) },
};

/** The subcommand: the first argument that is neither a listed flag nor a
 * listed flag's value. null = an unlisted flag came first (refuse). */
function subcommand(name: string, argv: readonly string[]): string | null {
  const flags = PRE_FLAGS[name] ?? { bare: new Set<string>(), value: new Set<string>() };
  let i = 0;
  while (i < argv.length) {
    const a = argv[i];
    if (flags.value.has(a)) {
      if (i + 1 >= argv.length) return null;
      i += 2;
    } else if (a.startsWith("--") && a.includes("=")) {
      if (!flags.value.has(a.slice(0, a.indexOf("=")))) return null;
      i += 1;
    } else if (flags.bare.has(a)) i += 1;
    else if (a.startsWith("-")) return null;
    else return a;
  }
  return "";
}

export const READ_ONLY_ARGV: Record<string, (argv: readonly string[]) => boolean> = {
  crontab: (a) => a.length === 1 && a[0] === "-l",
  // a journal QUERY only: every mutator is refused (vacuum, rotate, flush,
  // setup-keys, sync, [smart-]relinquish-var, update-catalog — r3 minor 5)
  journalctl: (a) => !a.some((x) => /^--?(vacuum|rotate|flush|setup-keys|sync|relinquish-var|smart-relinquish-var|update-catalog)/.test(x)),
  // list-timers (the schedule view) and show (timer unit properties) — both read-only queries
  systemctl: (a) => ["list-timers", "show"].includes(subcommand("systemctl", a) ?? ""),
  timedatectl: (a) => a[0] === "show" && a.includes("Timezone"),
  // no config or exec overrides before the subcommand: `-c core.fsmonitor=<cmd>`
  // (attached or not), --config-env and --exec-path can make git run a program
  // (B2 review r4 minor 3)
  git: (a) => !a.some((x) => /^(-c|--config-env|--exec-path)/.test(x)) && ["ls-files", "status", "rev-parse"].includes(subcommand("git", a) ?? ""),
};

/** execFile(name, argv) → stdout. Rejects with ToolError (exit code + first stderr line). */
export function runTool(name: string, argv: readonly string[], opts: RunOpts = {}): Promise<string> {
  const allowed = READ_ONLY_ARGV[name];
  if (!allowed || !allowed(argv)) {
    return Promise.reject(new Error(`refusing to run ${name} ${argv.join(" ")}: not a read-only tool call (Invariant R)`));
  }
  let bin: string;
  try {
    bin = toolPath(name);
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise((resolve, reject) => {
    cp.execFile(
      bin,
      [...argv],
      {
        timeout: opts.timeoutMs ?? 10_000,
        maxBuffer: opts.maxBytes ?? 4 * 1024 * 1024,
        // A minimal environment (no PiTasker settings reach the tools); in tests
        // the fakes also get their FAKE_* settings.
        env: { PATH: process.env.PATH, LANG: "C.UTF-8", HOME: os.homedir(), ...fakeEnv(), ...(opts.env ?? {}) },
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout));
        const e = err as NodeJS.ErrnoException & { code?: number | string };
        const first = String(stderr).split("\n").find((l) => l.trim()) ?? "";
        const why = e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "output too large" : first || e.message;
        reject(new ToolError(`${name} failed: ${why.slice(0, 200)}`, e.code ?? null, String(stderr)));
      },
    );
  });
}
