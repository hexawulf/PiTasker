// Task routes — read only (Invariant R, 4.0). The write and run routes
// (POST/PATCH/DELETE, /run, /runner, /toggle-system-managed, /api/import-cronjobs)
// are gone with the runner and the crontab writer: PiTasker never writes a
// crontab and never runs a job command. The tasks tables are retired (one-time
// JSON export at startup; migration 4.1 drops them); these GETs keep serving
// what is in the database until the Builder replaces their consumers.
import express, { type Request, type Response } from "express";
import type { Task, TaskView } from "@shared/schema";
import { cachedCrontab } from "../crontab/cache";
import { redact } from "../fleet/redact";
import { isAuthenticated } from "../middleware/authMiddleware";
import { cronSeenFor } from "../services/cronSeen";
import { checkCommand } from "../services/scriptCheck";
import { storage } from "../storage";
import { cronStates } from "../crontab/sync";
import { wrapWith } from "./http";

const router = express.Router();
router.use("/api/tasks", isAuthenticated);
router.use("/api/runs", isAuthenticated);

const wrap = wrapWith("tasks");

function idParam(req: Request, res: Response): number | null {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ message: "Invalid task ID" });
    return null;
  }
  return id;
}

async function buildTaskViews(tasks: Task[]): Promise<TaskView[]> {
  const [cron, latest, seen] = await Promise.all([cachedCrontab(), storage.latestRuns(), cronSeenFor(tasks)]);
  const states = cron ? cronStates(cron.doc, tasks) : new Map();
  return tasks.map((t) => {
    const run = latest.get(t.id);
    return {
      ...t,
      output: t.output === null ? null : redact(t.output),
      runner: t.isSystemManaged === false ? "pitasker" : "cron",
      cronState: states.get(t.id) ?? null,
      lastRunInfo: run
        ? { id: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, durationMs: run.durationMs, exitCode: run.exitCode, trigger: run.trigger }
        : null,
      cronSeen: seen.get(t.id) ?? null,
    };
  });
}

router.get(
  "/api/tasks",
  wrap(async (_req, res) => {
    res.json(await buildTaskViews(await storage.getAllTasks()));
  }),
);

router.get(
  "/api/tasks/export",
  wrap(async (req, res) => {
    const tasks = await storage.getAllTasks();
    const out = tasks.map((t) => ({
      id: t.id,
      name: t.name,
      schedule: t.cronSchedule,
      command: t.command,
      runner: t.isSystemManaged === false ? "pitasker" : "cron",
      createdAt: t.createdAt,
    }));
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", 'attachment; filename="pitasker-tasks.json"');
    res.send(req.query.pretty === "true" ? JSON.stringify(out, null, 2) : JSON.stringify(out));
  }),
);

router.get(
  "/api/tasks/:id",
  wrap(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const task = await storage.getTask(id);
    if (!task) return res.status(404).json({ message: "Task not found" });
    res.json((await buildTaskViews([task]))[0]);
  }),
);

router.get(
  "/api/tasks/:id/runs",
  wrap(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    res.json(await storage.listRuns(id));
  }),
);

router.get(
  "/api/runs/:id",
  wrap(async (req, res) => {
    const id = idParam(req, res);
    if (id === null) return;
    const run = await storage.getRun(id);
    if (!run) return res.status(404).json({ message: "Run not found" });
    res.json({ ...run, stdout: run.stdout === null ? null : redact(run.stdout), stderr: run.stderr === null ? null : redact(run.stderr) });
  }),
);

router.get(
  "/api/scripts/check",
  isAuthenticated,
  wrap(async (req, res) => {
    const command = typeof req.query.command === "string" ? req.query.command : "";
    if (!command.trim() || command.length > 1000) return res.status(400).json({ message: "command is required" });
    res.json(await checkCommand(command));
  }),
);

export default router;
