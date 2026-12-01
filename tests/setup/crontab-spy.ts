// Invariant R, enforced across the whole unit suite: if any code path spawns
// the crontab binary with any argument other than exactly ["-l"], the call
// throws here and the offending test fails. Loaded after tests/setup/env.ts
// (vitest.config.ts setupFiles), so it is active in every test file.
//
// How the patch reaches the app code: CJS builtins' default import is the live
// module.exports object, so replacing a property here is visible to every
// module that calls `cp.execFile(...)` through the default import (the only
// shape server code may use — the static scan in tests/unit/invariant-r.test.ts
// forbids importing child_process anywhere outside server/fleet/tools.ts).
// Named imports (`import { execFile } from "child_process"`) are snapshotted
// by Node at import time and would NOT see the patch — which is exactly why
// tools.ts uses the default import, and why the self-test below proves the
// spy fires.
import cp from "child_process";

const ALLOWED = ["-l"];

const crontabish = (file: string): boolean => (file.replaceAll("\\", "/").split("/").pop() ?? file) === "crontab";

const deny = (call: string, argv: readonly unknown[]) => {
  throw new Error(`Invariant R violated: ${call} with argv ${JSON.stringify(argv)} — only ${JSON.stringify(ALLOWED)} is allowed`);
};

function checkArgs(call: string, file: unknown, argv: unknown): void {
  if (typeof file !== "string") return;
  const args = Array.isArray(argv) ? argv : [];
  if (/\s/.test(file)) {
    checkShellCommand(call, file); // spawn("crontab -r", { shell: true }) and friends
    return;
  }
  if (crontabish(file)) {
    if (args.length !== ALLOWED.length || args.some((a, i) => a !== ALLOWED[i])) deny(call, args);
  } else {
    checkWrapper(call, file, args); // sh -c "…crontab…" / env crontab …
  }
}

function checkShellCommand(call: string, command: unknown): void {
  if (typeof command !== "string") return;
  // EVERY crontab occurrence in the string, not just the first.
  // greedy up to the next operator / crontab / end: the args ARE captured
  // (a lazy group with \s in the lookahead stopped at zero args, so the check never saw them)
  for (const m of command.matchAll(/\bcrontab\b((?:\s+\S+)*)(?=\s*(?:\bcrontab\b|[;&|<>]|$))/g)) {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    if (args.length !== ALLOWED.length || args.some((a, i) => a !== ALLOWED[i])) deny(call, args);
  }
}

const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "env"]);

/** A call through a shell or env wrapper: every argument is checked as a command string. */
function checkWrapper(call: string, file: string, argv: unknown): void {
  const base = file.replaceAll("\\", "/").split("/").pop() ?? file;
  if (!SHELL_WRAPPERS.has(base)) return;
  const args = Array.isArray(argv) ? argv : [];
  for (const a of args) checkShellCommand(call, a);
}

type AnyFn = (...args: never[]) => unknown;

/** Wrap (file, args, ...) or (command, ...) style child_process entry points. */
function guard(name: string, orig: AnyFn, mode: "file" | "shell"): AnyFn {
  const wrapped = function (this: unknown, ...args: never[]) {
    if (mode === "file") checkArgs(`${name}(${args[0]}, …)`, args[0], args[1]);
    else checkShellCommand(`${name}(${args[0]})`, args[0]);
    return orig.apply(this, args);
  } as AnyFn & { __crontabSpy: boolean };
  wrapped.__crontabSpy = true;
  return wrapped;
}

for (const [name, mode] of [
  ["spawn", "file"],
  ["spawnSync", "file"],
  ["execFile", "file"],
  ["execFileSync", "file"],
  ["exec", "shell"],
  ["execSync", "shell"],
] as const) {
  const orig = (cp as unknown as Record<string, AnyFn>)[name];
  if (typeof orig !== "function") throw new Error(`crontab spy: child_process.${name} is missing`);
  Object.defineProperty(cp, name, { value: guard(name, orig, mode), configurable: true, writable: true });
}

/** True when the patch is live in this process (tests/unit/invariant-r.test.ts asserts this). */
export const spyIsLive = () => Boolean(((cp as unknown as Record<string, unknown>).execFile as { __crontabSpy?: boolean } | undefined)?.__crontabSpy);
