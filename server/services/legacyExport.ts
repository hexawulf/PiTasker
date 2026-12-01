// 4.0 retires the tasks tables: the live crontab is the source of truth and
// PiTasker no longer runs anything. `tasks` and `task_runs` stay in the DB,
// unused, until migration 4.1 drops them — but their contents leave once, at
// hub startup, as JSON next to the other state files. The export runs only if
// no legacy-tasks-*.json exists yet, never blocks startup, and the file is
// 0600. Run output goes through the redactor: rows written before redaction
// was added may still hold secrets, and the file must never improve on that.
import fs from "fs";
import path from "path";
import { stateDir } from "../crontab/store";
import { redact } from "../fleet/redact";
import { storage } from "../storage";

const LEGACY_RE = /^legacy-tasks-\d{8}T\d{9}Z\.json$/;

export function legacyTasksExported(dir = stateDir()): boolean {
  try {
    return fs.readdirSync(dir).some((n) => LEGACY_RE.test(n));
  } catch {
    return false;
  }
}

/**
 * Export tasks + task_runs to PITASKER_STATE_DIR/legacy-tasks-<ts>.json (0600),
 * once. Returns the file name, or null when there is nothing to do or it fails
 * (a failure is logged, never thrown: the hub must still start).
 */
export async function exportLegacyTasks(now = new Date()): Promise<string | null> {
  try {
    if (legacyTasksExported()) return null;
    const [tasks, runs] = await Promise.all([storage.getAllTasks(), storage.allRuns()]);
    const ts = now.toISOString().replace(/[-:]/g, "").replace(".", "");
    const dir = stateDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `legacy-tasks-${ts}.json`);
    // redact the free-text columns the same way the live views do
    const safeTasks = tasks.map((t) => ({ ...t, command: redact(t.command), output: t.output === null ? null : redact(t.output) }));
    const safeRuns = runs.map((r) => ({
      ...r,
      stdout: r.stdout === null ? null : redact(r.stdout),
      stderr: r.stderr === null ? null : redact(r.stderr),
    }));
    const payload = JSON.stringify({ exportedAt: now.toISOString(), tasks: safeTasks, task_runs: safeRuns }, null, 2);
    await fs.promises.writeFile(file, payload, { mode: 0o600 });
    return path.basename(file);
  } catch (e) {
    console.warn(`[startup] legacy tasks export failed: ${(e as Error).message}`);
    return null;
  }
}
