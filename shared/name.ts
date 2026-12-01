// A readable task name for a crontab line (4.0: shared — the server named imported
// tasks with this in 3.x; the Builder names rows with it). Pure: no node built-ins.
//
// The name is the file name of the program the line really runs. It skips:
//   - leading environment assignments   TZ=Europe/Berlin /home/user/bin/report.sh
//   - interpreters, wrappers and their options  nice -n 10 /home/user/bin/job.sh
//   - run wrappers up to their "--"     kuma-push-run.sh duckdns -- duck.sh
// A line with nothing left after that keeps its first word, as before.
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const INTERPRETERS = new Set(["bash", "sh", "zsh", "dash", "env", "nice", "ionice", "nohup", "timeout", "python", "python3", "node", "perl", "ruby"]);
// Options of those programs that take the next word as their value (nice -n 10).
const OPTIONS_WITH_VALUE: Record<string, Set<string>> = {
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "--class", "-n", "--classdata", "-p", "--pid", "-P", "--pgid", "-u", "--uid"]),
  timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
};
// Programs whose first plain word is an operand, not the program (timeout 5m job.sh).
const LEADING_OPERAND = new Set(["timeout"]);
const WRAPPERS_WITH_SEPARATOR = new Set(["kuma-push-run.sh"]);
const REDIRECT = /^(\d?>>?|<|\||&&|;|2>&1)/;

/** path.basename for the browser too (no node:path import). */
const basename = (p: string) => {
  const i = p.replaceAll("\\", "/").lastIndexOf("/");
  return i === -1 ? p : p.slice(i + 1);
};

function programToken(command: string): string | undefined {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  let wrapper: string | undefined; // the interpreter or wrapper whose options are being skipped
  let operandPending = false;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (REDIRECT.test(tok)) return undefined;
    const base = basename(tok);
    if (ENV_ASSIGNMENT.test(tok)) {
      i++;
    } else if (tok.startsWith("-")) {
      i += wrapper && OPTIONS_WITH_VALUE[wrapper]?.has(tok) ? 2 : 1;
    } else if (operandPending) {
      operandPending = false;
      i++;
    } else if (INTERPRETERS.has(base)) {
      wrapper = base;
      operandPending = LEADING_OPERAND.has(base);
      i++;
    } else if (WRAPPERS_WITH_SEPARATOR.has(base)) {
      const sep = tokens.indexOf("--", i + 1);
      if (sep === -1) return tok;
      wrapper = undefined;
      i = sep + 1;
    } else {
      return tok;
    }
  }
  return undefined;
}

/** A name for an imported line: its PiTasker name, else the script's file name. */
export function nameForJob(job: { name?: string | null; command: string; schedule: string }): string {
  if (job.name) return job.name.slice(0, 100);
  const first = programToken(job.command) ?? job.command.trim().split(/\s+/)[0] ?? "job";
  const base = basename(first).replace(/[^\w.@-]+/g, "") || "job";
  return `${base}${job.schedule === "@reboot" ? " (boot)" : ""}`.slice(0, 100);
}
