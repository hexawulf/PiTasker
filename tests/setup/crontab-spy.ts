// Invariant R, enforced across the whole unit suite: if any server code path
// spawns the crontab binary with any argument other than exactly ["-l"], the
// call throws here and the offending test fails. Loaded after tests/setup/env.ts
// (vitest.config.ts setupFiles), so it is active in every test file.
import cp from "child_process";

const ALLOWED = ["-l"];

const crontabish = (file: string): boolean => {
  const base = file.replaceAll("\\", "/").split("/").pop() ?? file;
  return base === "crontab" || process.env.PITASKER_CRONTAB_BIN === file;
};

const deny = (how: string, argv: readonly unknown[]) => {
  throw new Error(`Invariant R violated: crontab ${how} with argv ${JSON.stringify(argv)} — only ${JSON.stringify(ALLOWED)} is allowed`);
};

function checkArgs(call: string, file: unknown, argv: unknown): void {
  if (typeof file !== "string" || !crontabish(file)) return;
  const args = Array.isArray(argv) ? argv : [];
  if (args.length !== ALLOWED.length || args.some((a, i) => a !== ALLOWED[i])) deny(call, args);
}

function checkShellCommand(call: string, command: unknown): void {
  if (typeof command !== "string") return;
  const m = /\bcrontab\b((?:\s+\S+)*?)(?:\s*[;&|<>]|\s*$)/.exec(command);
  if (m) {
    const args = m[1].trim().split(/\s+/).filter(Boolean);
    if (args.length !== ALLOWED.length || args.some((a, i) => a !== ALLOWED[i])) deny(call, args);
  }
}

type AnyFn = (...args: never[]) => unknown;

/** Wrap (file, args, ...) or (command, ...) style child_process entry points. */
function guard<T extends AnyFn>(orig: T, mode: "file" | "shell"): T {
  return function (this: unknown, ...args: never[]) {
    if (mode === "file") checkArgs(`${name}(${args[0]}, …)`, args[0], args[1]);
    else checkShellCommand(`${name}(${args[0]})`, args[0]);
    return orig.apply(this, args);
  } as T;
}

// CJS builtins: the default import is the module.exports object, so patching
// it here is visible to every module that imports the named functions.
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
  Object.defineProperty(cp, name, { value: guard(orig, mode), configurable: true, writable: true });
}
