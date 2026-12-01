// Tasks ⇄ the user's crontab — the read half (4.0).
//
// The write half (applyTask, removeTask, exportToCrontab, importFromCrontab)
// is gone: PiTasker never writes a crontab and never imports lines into its
// own database anymore. What stays are the pure helpers the read-only views
// use to say where a task's line stands in the crontab.
import type { Task } from "@shared/schema";
import { findJob, listJobs, type CrontabDoc, type Job } from "./document";

/** The line in the crontab for a task: by its crontab id, else an unmarked line with the same command. */
export function jobForTask(doc: CrontabDoc, task: Pick<Task, "crontabId" | "command">): Job | undefined {
  return findJob(doc, task.crontabId, task.command);
}

export type CronState = "active" | "disabled" | "missing";

/** Where each crontab-run task stands in `doc`. */
export function cronStates(doc: CrontabDoc, tasks: Task[]): Map<number, CronState> {
  const out = new Map<number, CronState>();
  for (const t of tasks) {
    if (t.isSystemManaged === false) continue;
    const job = jobForTask(doc, t);
    out.set(t.id, !job ? "missing" : job.disabled ? "disabled" : "active");
  }
  return out;
}

/** Active crontab lines that a PiTasker-run task also ran (historical: the runner is gone in 4.0). */
export function doubleRuns(doc: CrontabDoc, tasks: Task[]): { taskId: number; line: string }[] {
  const active = listJobs(doc).filter((j) => !j.disabled);
  const out: { taskId: number; line: string }[] = [];
  for (const t of tasks) {
    if (t.isSystemManaged !== false) continue;
    const j = active.find((x) => x.command.trim() === t.command.trim());
    if (j) out.push({ taskId: t.id, line: `${j.schedule} ${j.command}` });
  }
  return out;
}
