// A readable task name for an imported crontab line.
//
// The name is the file name of the program the line really runs. It skips:
//   - leading environment assignments   TZ=Asia/Taipei /home/zk/bin/report.sh
//   - interpreters and their flags      /usr/bin/bash -e /home/zk/bin/job.sh
//   - run wrappers up to their "--"     kuma-push-run.sh pa-duckdns -- duck.sh
// A line with nothing left after that keeps its first word, as before.
import path from "path";

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const INTERPRETERS = new Set(["bash", "sh", "zsh", "dash", "env", "nice", "ionice", "nohup", "python", "python3", "node", "perl", "ruby"]);
const WRAPPERS_WITH_SEPARATOR = new Set(["kuma-push-run.sh"]);
const REDIRECT = /^(\d?>>?|<|\||&&|;|2>&1)/;

function programToken(command: string): string | undefined {
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (REDIRECT.test(tok)) return undefined;
    const base = path.basename(tok);
    if (ENV_ASSIGNMENT.test(tok) || tok.startsWith("-")) {
      i++;
    } else if (INTERPRETERS.has(base)) {
      i++;
    } else if (WRAPPERS_WITH_SEPARATOR.has(base)) {
      const sep = tokens.indexOf("--", i + 1);
      if (sep === -1) return tok;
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
  const base = path.basename(first).replace(/[^\w.@-]+/g, "") || "job";
  return `${base}${job.schedule === "@reboot" ? " (boot)" : ""}`.slice(0, 100);
}
