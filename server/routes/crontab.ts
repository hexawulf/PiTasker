// The crontab itself — read only (Invariant R, 4.0). Every line, as written,
// plus the drift check. The write routes (import, export, backups, restore)
// are gone: PiTasker never writes a crontab. The Builder's preview (B2) becomes
// the raw view.
import express from "express";
import { describeCron } from "@shared/cron";
import { cachedCrontab } from "../crontab/cache";
import { listJobs } from "../crontab/document";
import { readCrontab } from "../crontab/store";
import { cronStates, doubleRuns, jobForTask } from "../crontab/sync";
import { isAuthenticated } from "../middleware/authMiddleware";
import { storage } from "../storage";
import { wrapWith } from "./http";

const router = express.Router();
router.use(isAuthenticated);

const wrap = wrapWith("crontab");

/** Every line with its kind; job lines carry their id, description and linked task. */
router.get(
  "/",
  wrap(async (_req, res) => {
    const { text, hash, doc } = (await cachedCrontab()) ?? (await readCrontab());
    const tasks = await storage.getAllTasks();
    const jobs = new Map(listJobs(doc).map((j) => [j.index, j]));
    const taskFor = new Map<string, number>();
    for (const t of tasks) {
      if (t.isSystemManaged === false) continue;
      const j = jobForTask(doc, t);
      if (j) taskFor.set(j.id, t.id);
    }
    res.json({
      text,
      hash,
      lines: doc.lines.map((l, i) => {
        const j = jobs.get(i);
        return {
          n: i + 1,
          kind: l.kind,
          raw: l.raw,
          ...(j
            ? { id: j.id, managed: j.managed, schedule: j.schedule, command: j.command, description: describeCron(j.schedule), taskId: taskFor.get(j.id) ?? null }
            : {}),
          ...(l.kind === "env" ? { envName: l.envName } : {}),
        };
      }),
      doubleRuns: doubleRuns(doc, tasks),
    });
  }),
);

router.get(
  "/validate",
  wrap(async (_req, res) => {
    const { doc } = (await cachedCrontab()) ?? (await readCrontab());
    const tasks = await storage.getAllTasks();
    const states = cronStates(doc, tasks);
    const discrepancies: { type: string; taskId?: number; details: string }[] = [];
    for (const t of tasks) {
      const s = states.get(t.id);
      if (s === "missing") discrepancies.push({ type: "missing_in_crontab", taskId: t.id, details: `"${t.name}" runs from the crontab but has no line there` });
      if (s === "disabled") discrepancies.push({ type: "disabled_in_crontab", taskId: t.id, details: `"${t.name}" is commented out in the crontab` });
      if (s === "active") {
        const j = jobForTask(doc, t)!;
        if (j.schedule !== t.cronSchedule) discrepancies.push({ type: "schedule_mismatch", taskId: t.id, details: `DB has "${t.cronSchedule}", crontab has "${j.schedule}"` });
        if (j.command.trim() !== t.command.trim()) discrepancies.push({ type: "command_mismatch", taskId: t.id, details: `DB has "${t.command}", crontab has "${j.command}"` });
      }
    }
    for (const d of doubleRuns(doc, tasks)) discrepancies.push({ type: "runs_twice", taskId: d.taskId, details: `PiTasker and the crontab both run this command: ${d.line}` });
    res.json({ isValid: discrepancies.length === 0, discrepancies });
  }),
);

export default router;
