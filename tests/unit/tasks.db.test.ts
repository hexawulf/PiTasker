import fs from "fs";
import path from "path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { legacyTasksExported } from "../../server/services/legacyExport";
import { storage } from "../../server/storage";
import { hasPg } from "../setup/pg";
import { resetDb, setCrontab, startApp, type Client } from "./helpers/app";

const CURATED = fs.readFileSync(path.join(__dirname, "..", "fixtures", "crontab.curated"), "utf8");

let c: Client;
beforeEach(async () => {
  c?.close();
  await resetDb();
  setCrontab(CURATED);
  c = await startApp();
});
afterAll(() => {
  c?.close();
});

// 4.0 (Invariant R): the write/run route tests (create/edit/delete, /run,
// /runner, import, export, backups) went with the routes and the runner —
// see REMOVED-TESTS.md. What stays: the read-only views, the startup
// hygiene of the retired tables, and the legacy export.
describe.skipIf(!hasPg)("read-only views", () => {
  it("GET /api/crontab returns every line as written", async () => {
    const r = await c.req("GET", "/api/crontab");
    expect(r.body.text).toBe(CURATED);
    expect(r.body.lines.map((l: { raw: string }) => l.raw).join("\n") + "\n").toBe(CURATED);
    expect(r.body.lines.find((l: { kind: string; managed?: boolean }) => l.kind === "job" && l.managed)).toBeTruthy();
  });

  it("GET /api/tasks lists the tasks with their cron state and run info", async () => {
    // a command that is in the fixture crontab, read from the fixture (no home path baked into this file)
    const cmd = /^@daily (\S+)$/m.exec(CURATED)![1];
    const t = await storage.createTask({ name: "rot", cronSchedule: "@daily", command: cmd, isSystemManaged: true });
    await storage.createRun(t.id, "manual");
    const [run] = (await storage.listRuns(t.id)).map((r) => r);
    const view = (await c.req("GET", "/api/tasks")).body.find((x: { id: number }) => x.id === t.id);
    expect(view).toMatchObject({ runner: "cron", cronState: "active" });
    expect(view.lastRunInfo).toMatchObject({ id: run.id, status: "running", trigger: "manual" });
    expect((await c.req("GET", `/api/tasks/${t.id}/runs`)).body).toHaveLength(1);
  });

  it("GET /api/runs/:id redacts the retained streams", async () => {
    const t = await storage.createTask({ name: "r", cronSchedule: "@daily", command: "x", isSystemManaged: true });
    const run = await storage.createRun(t.id, "manual");
    await storage.finishRun(run.id, { status: "failed", stdout: "API_TOKEN=hunter2\n", stderr: null });
    const r = await c.req("GET", `/api/runs/${run.id}`);
    expect(r.body.stdout).not.toContain("hunter2");
  });
});

describe.skipIf(!hasPg)("startup hygiene", () => {
  it("stale state is reset at start", async () => {
    const t = await storage.createTask({ name: "stuck", cronSchedule: "* * * * *", command: "x", status: "running", isSystemManaged: true, lastRun: new Date(Date.now() + 30 * 86400_000) });
    const own = await storage.createTask({ name: "own", cronSchedule: "* * * * *", command: "y", status: "running", isSystemManaged: false });
    const run = await storage.createRun(own.id, "schedule");
    const r = await storage.resetStaleState();
    expect(r).toEqual({ runs: 1, cronTasks: 1, ownTasks: 1, futureLastRun: 1 });
    expect((await storage.getTask(t.id))!).toMatchObject({ status: "pending", lastRun: null });
    expect((await storage.getTask(own.id))!.status).toBe("failed");
    expect((await storage.getRun(run.id))!.status).toBe("interrupted");
  });
});

describe.skipIf(!hasPg)("legacy tasks export", () => {
  const stateDir = () => process.env.PITASKER_STATE_DIR!;

  it("exports tasks and runs once, 0600, redacted, and never again", async () => {
    fs.rmSync(stateDir(), { recursive: true, force: true });
    const t = await storage.createTask({ name: "old", cronSchedule: "@daily", command: "/home/user/bin/x", isSystemManaged: true });
    const run = await storage.createRun(t.id, "manual");
    // a row written before redaction existed may hold a secret: the export must not
    await storage.finishRun(run.id, { status: "failed", stdout: "API_TOKEN=hunter2\n", stderr: null });
    await storage.updateTask(t.id, { output: "password=hunter2" });

    const { exportLegacyTasks } = await import("../../server/services/legacyExport");
    const name = await exportLegacyTasks(new Date("2026-12-01T00:00:00Z"));
    expect(name).toMatch(/^legacy-tasks-20261201T000000000Z\.json$/);
    const file = path.join(stateDir(), name!);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const raw = fs.readFileSync(file, "utf8");
    expect(raw).not.toContain("hunter2");
    const payload = JSON.parse(raw);
    expect(payload.tasks).toHaveLength(1);
    expect(payload.task_runs).toHaveLength(1);
    expect(payload.task_runs[0]).toMatchObject({ taskId: t.id, trigger: "manual" });
    expect(legacyTasksExported()).toBe(true);

    // A second startup exports nothing new.
    fs.writeFileSync(path.join(stateDir(), "marker.txt"), "kept");
    expect(await exportLegacyTasks()).toBeNull();
    expect(fs.readFileSync(path.join(stateDir(), "marker.txt"), "utf8")).toBe("kept");
    expect(fs.readdirSync(stateDir()).filter((n) => n.startsWith("legacy-tasks-"))).toHaveLength(1);
  });
});

describe.skipIf(!hasPg)("auth", () => {
  it("login, me, logout", async () => {
    expect((await c.req("GET", "/api/auth/me")).body.user.username).toBe("admin");
    expect((await c.req("POST", "/api/auth/logout", {})).status).toBe(200);
    expect((await c.req("GET", "/api/auth/me")).status).toBe(401);
  });

  it("change-password enforces the rules", async () => {
    const bad = await c.req("POST", "/api/auth/change-password", { currentPassword: "correct horse battery staple", newPassword: "short", confirmNewPassword: "short" });
    expect(bad.status).toBe(400);
    const wrong = await c.req("POST", "/api/auth/change-password", { currentPassword: "nope", newPassword: "a-much-better-passphrase", confirmNewPassword: "a-much-better-passphrase" });
    expect(wrong.status).toBe(401);
    const ok = await c.req("POST", "/api/auth/change-password", { currentPassword: "correct horse battery staple", newPassword: "a-much-better-passphrase", confirmNewPassword: "a-much-better-passphrase" });
    expect(ok.status).toBe(200);
  });

  it("rate-limits login attempts", async () => {
    const anon = await startApp({ login: false });
    const { loginLimiter } = await import("../../server/routes/auth");
    loginLimiter.reset();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await anon.req("POST", "/api/auth/login", { username: "admin", password: "wrong" })).status;
    expect(last).toBe(429);
    loginLimiter.reset();
    anon.close();
  });
});
