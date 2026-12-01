import { pgTable, text, serial, integer, boolean, timestamp, varchar, json, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { z } from "zod";
import { CONTROL_CHARS, parseCron } from "./cron";

// Schema changes go through migrations/ (npm run db:generate, then
// npm run db:migrate) — never `db:push` against a live database.

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

/**
 * RETIRED in 4.0 (Invariant R): PiTasker no longer schedules or runs tasks;
 * the live crontab is the source of truth. The rows stay for the one-time JSON
 * export at startup; migration 4.1 drops both tables.
 */
export const tasks = pgTable("tasks", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  cronSchedule: text("cron_schedule").notNull(),
  command: text("command").notNull(),
  // Result of the last run PiTasker itself started: pending, running, success, failed.
  status: text("status").notNull().default("pending"),
  lastRun: timestamp("last_run"),
  output: text("output"),
  createdAt: timestamp("created_at").defaultNow().notNull(),

  crontabId: text("crontab_id").unique(),
  syncedToCrontab: boolean("synced_to_crontab").default(false),
  crontabSyncedAt: timestamp("crontab_synced_at"),
  source: text("source").default("pitasker"), // "pitasker" | "crontab" | "imported"
  isSystemManaged: boolean("is_system_managed").default(true),
});

/** One run PiTasker started while the runner existed (retired with it in 4.0). Kept for the legacy export; 4.1 drops it. */
export const taskRuns = pgTable(
  "task_runs",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    trigger: text("trigger").notNull(), // "schedule" | "manual"
    status: text("status").notNull(), // "running" | "success" | "failed" | "timeout" | "interrupted"
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    exitCode: integer("exit_code"),
    signal: text("signal"),
    stdout: text("stdout"),
    stderr: text("stderr"),
    truncated: boolean("truncated").notNull().default(false),
  },
  (t) => [index("task_runs_task_started_idx").on(t.taskId, t.startedAt)],
);

/** connect-pg-simple's table (created by hand on older installs; migration 0001 uses IF NOT EXISTS). */
export const session = pgTable(
  "session",
  {
    sid: varchar("sid").primaryKey(),
    sess: json("sess").notNull(),
    expire: timestamp("expire", { precision: 6 }).notNull(),
  },
  (t) => [index("IDX_session_expire").on(t.expire)],
);

/**
 * A Crontab Builder draft, one per node × owner (4.0). `doc` is the builder
 * document; `baseHash` is the crontab hash it was loaded from, so the install
 * snippet can refuse when the live crontab changed since. Drafts live on the
 * hub only and never reach a node (Invariant R).
 */
export const drafts = pgTable(
  "drafts",
  {
    node: text("node").notNull(),
    owner: text("owner").notNull(),
    baseHash: text("base_hash").notNull(),
    doc: jsonb("doc").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("drafts_node_owner_key").on(t.node, t.owner)],
);

export const RUNS_KEEP = 50;

// ─── Validation ────────────────────────────────────────────────────────────

export const cronScheduleSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    const p = parseCron(val);
    if (!p.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: p.error });
  });

export const commandSchema = z
  .string()
  .trim()
  .min(1, "Command is required")
  .max(1000, "Command must be at most 1000 characters")
  .refine((v) => !CONTROL_CHARS.test(v), "Command must be a single line without control characters");

export const taskNameSchema = z
  .string()
  .trim()
  .min(1, "Task name is required")
  .max(100, "Task name must be less than 100 characters")
  .refine((v) => !CONTROL_CHARS.test(v) && !v.includes("\t"), "Task name must not contain control characters");

/** The shape of a row in the retired tasks table (validated the same way the 3.x editor did). */
export const taskInputSchema = z
  .object({
    name: taskNameSchema,
    cronSchedule: cronScheduleSchema,
    command: commandSchema,
    /** true = the crontab ran it (default), false = PiTasker's runner did (removed in 4.0). */
    isSystemManaged: z.boolean().optional().default(true),
  })
  .superRefine((t, ctx) => {
    if (!t.isSystemManaged && t.cronSchedule.trim().toLowerCase() === "@reboot") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["cronSchedule"], message: "@reboot needs the crontab as runner" });
    }
  });

export const taskPatchSchema = z
  .object({
    name: taskNameSchema,
    cronSchedule: cronScheduleSchema,
    command: commandSchema,
  })
  .partial()
  .strict();

export const insertUserSchema = z.object({ username: z.string().min(1), password: z.string().min(1) });

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;
export type InsertTask = typeof tasks.$inferInsert;
export type UpdateTask = Partial<Omit<typeof tasks.$inferInsert, "id">>;
export type Task = typeof tasks.$inferSelect;
export type TaskRun = typeof taskRuns.$inferSelect;
export type Draft = typeof drafts.$inferSelect;

/** The Builder's draft document (jsonb in the drafts table): the rows as written. */
const draftLineSchema = z
  .object({ kind: z.enum(["job", "env", "comment", "blank"]), text: z.string().max(4000) })
  .strict()
  .refine((l) => l.kind === "blank" || l.text.length > 0, { message: "only blank rows may be empty" })
  .refine((l) => !/[\r\n]/.test(l.text.replace(/\r$/, "")), { message: "a row is one line" }); // a single trailing \r is a CRLF file, not a second line

export const draftDocSchema = z
  .object({
    lines: z.array(draftLineSchema).max(2000),
    trailingNewline: z.boolean(),
  })
  .strict();

export const DRAFT_NODE_RE = /^[a-z0-9-]{1,32}$/; // a fleet host id ("local" = the hub)
export const DRAFT_OWNERS = ["zk", "root"] as const;

/** PUT /api/drafts/:node/:owner — the only new write route of 4.0. */
export const draftPutSchema = z
  .object({
    /** sha256 of the crontab the draft was loaded from ("" for a new blank one). */
    baseHash: z.string().regex(/^[0-9a-f]{64}$|^$/, "baseHash must be a sha256 hex string or empty"),
    doc: draftDocSchema,
  })
  .strict();

export type DraftDoc = z.infer<typeof draftDocSchema>;

/** What GET /api/tasks returns per task: the row plus where it stands. */
export type TaskView = Task & {
  runner: "cron" | "pitasker";
  /** cron runner: the line in the crontab — active, disabled by hand, or missing. */
  cronState: "active" | "disabled" | "missing" | null;
  lastRunInfo: Pick<TaskRun, "id" | "status" | "startedAt" | "finishedAt" | "durationMs" | "exitCode" | "trigger"> | null;
  /** cron runner: the latest start cron logged (journal) or the job's log file changed, where known. */
  cronSeen: { at: string; source: "journal" | "logfile"; detail?: string } | null;
};
