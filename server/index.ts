// PiTasker server bootstrap.
//   env check ─► schema check (refuses to start with pending migrations)
//   ─► reset stale run state ─► one-time legacy tasks export ─► listen
// 4.0: no scheduler, no runner (Invariant R) — the crontab runs every job.
import "dotenv/config";
import path from "path";
import { fileURLToPath } from "url";
import connectPgSimple from "connect-pg-simple";
import session from "express-session";
import { createApp, findStaticDir } from "./app";
import { pool } from "./db";
import { exportLegacyTasks } from "./services/legacyExport";
import { logRetentionService } from "./services/logRetentionService";
import { storage } from "./storage";
import { version } from "./version";
// @ts-expect-error — plain ESM shared with scripts/migrate.mjs
import { migrationStatus } from "../scripts/migrate-core.mjs";

const fatal = (msg: string): never => {
  console.error(`FATAL: ${msg}`);
  process.exit(1);
};

if (process.env.PITASKER_MODE === "agent") fatal("PITASKER_MODE=agent: the agent is dist/agent.mjs (scripts/install-agent.sh), not the hub's dist/index.js");

const secret = process.env.SESSION_SECRET ?? "";
if (!secret) fatal("SESSION_SECRET is not set (.env). Generate one: openssl rand -hex 32");
if (secret.length < 16) fatal("SESSION_SECRET is too short (min 16 characters; use openssl rand -hex 32)");
if (secret.length < 32) console.warn("[server] SESSION_SECRET is shorter than 32 characters; consider openssl rand -hex 32");
const PORT = Number(process.env.PORT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) fatal("PORT must be an integer between 1 and 65535 (.env)");

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const client = await pool.connect();
  try {
    const s = await migrationStatus(client);
    if (s.pending.length || s.baseline !== "none") {
      fatal(`database schema is not up to date (${s.baseline === "needed" ? "baseline mark + " : s.baseline === "partial" ? "PARTIAL schema; " : ""}pending: ${s.pending.join(", ") || "none"}). Run: npm run db:migrate`);
    }
  } finally {
    client.release();
  }

  // The tasks tables are retired in 4.0: their contents leave once, as JSON —
  // BEFORE the stale-state reset, so what was in the database is what is exported.
  const legacy = await exportLegacyTasks();
  if (legacy) console.log(`[server] exported the retired tasks tables to ${legacy}`);

  const stale = await storage.resetStaleState();
  if (stale.runs || stale.cronTasks || stale.ownTasks || stale.futureLastRun) {
    console.warn(`[server] reset stale state: ${stale.runs} run(s) interrupted, ${stale.cronTasks} crontab task(s) and ${stale.ownTasks} PiTasker task(s) no longer "running", ${stale.futureLastRun} future last_run cleared`);
  }

  logRetentionService.startScheduledCleanup();

  const PgSession = connectPgSimple(session);
  const staticDir = findStaticDir(__dirname);
  if (!staticDir) console.warn("[server] no frontend build found (npm run build)");
  const app = createApp({ sessionStore: new PgSession({ pool, pruneSessionInterval: 60 * 60 }), staticDir });
  const host = process.env.HOST || "0.0.0.0";
  const server = app.listen(PORT, host, () => console.log(`[express] PiTasker ${version} on ${host}:${PORT}`));

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received; shutting down`);
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 7_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[server] failed to start:", err);
  process.exit(1);
});
