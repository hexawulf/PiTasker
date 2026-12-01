# PiTasker — agent instructions

PiTasker is **read-only everywhere** (Invariant R, 4.0): it never writes a
crontab, never imports a scheduler, and never runs a job command, on any host —
the hub included. Its output is text the operator downloads or copies and
installs themselves. Treat the live crontabs as production data you may only
read.

## Commands

```bash
npm ci
npm run check                      # tsc (must pass)
npm run lint                       # eslint
npm run check:theme                # UI colours only from --pi-* tokens
PITASKER_TEST_PG_URL=postgres://postgres:…@127.0.0.1:5432/postgres npm test
PITASKER_TEST_PG_URL=… npm run test:e2e     # PW_CHROMIUM=/path/to/chrome if browsers aren't installed
PITASKER_TEST_PG_URL=… npm run screenshots  # refresh README screenshots from demo data
npm run build                      # client + server + dist/agent.mjs
npm run test:install               # installer tests (stubs; no root)
npm run check:shell                # shellcheck (SHELLCHECK_OPTS='-S warning' is set in package.json)
npm run db:generate                # after editing shared/schema.ts (then review the SQL)
npm run db:migrate | db:status     # never `drizzle-kit push` against a real database
```

## Rules

- **Never run the real `crontab` or touch a real database from tests.** Use
  the fake (`tests/fakes/crontab`, `FAKE_CRONTAB_FILE`) and scratch
  databases (`pitasker_test_*`, `pitasker_e2e`). The code enforces this
  under `VITEST` / `PITASKER_E2E`; don't weaken those guards.
- **Invariant R (4.0): nothing in `server/` writes a crontab, imports a
  scheduler (`node-cron` is gone from the project), or runs a job command.**
  The guard tests prove it and fail the build if a change reintroduces any of
  it: `tests/unit/invariant-r.test.ts` (static scan + the `runTool` argv
  allowlist), `tests/setup/crontab-spy.ts` (any crontab call that is not
  exactly `-l` fails the suite), and the non-GET route allowlist in
  `tests/unit/route-auth.test.ts`. Never weaken a guard test to make
  something pass — stop and reconsider the change instead.
- **The only program `server/` may run is through `runTool()`**
  (`server/fleet/tools.ts`): execFile, fixed argv, and a read-only allowlist
  (`crontab -l`, `journalctl`, `systemctl list-timers`, `timedatectl show`,
  `git ls-files`/`status`/`rev-parse` in the bin checkout). Add a program by
  extending the allowlist, never by importing `child_process` elsewhere.
- **The Builder produces text; the operator installs it.** Crontab edits are
  generated in the browser, saved as hub-side drafts, and installed by a
  snippet the operator runs. Never rebuild a crontab on the server.
- **Every `/api` route needs `isAuthenticated`** except `POST /api/auth/login`,
  `POST /api/auth/firebase-login`, and `GET /api/auth/config`;
  `tests/unit/route-auth.test.ts` fails otherwise — and it also fails when a
  new non-GET route appears that is not on its short allowlist (auth; drafts).
  State-changing requests are JSON (`sameOrigin`).
- **The fleet view is read-only (P3).** The agent (`server/agent/`) has
  exactly `GET /api/agent/health` and `GET /api/agent/cron`, no request
  parameters, no write code; `/api/fleet*` routes are GET only (the
  route-auth test checks). The collector runs programs only through
  `runTool()` and redacts before returning; a line holding `[REDACTED]` is
  locked in the Builder. Never add sudo, a sudoers rule, or
  `NoNewPrivileges=` (or an option that implies it) to the agent unit —
  setgid `crontab -l` needs it absent. The redactor
  (`server/fleet/redact.ts`) fails closed: never add a lookup or allowlist
  exception, and never make a rule weaker.
- `dist/agent.mjs` must stay self-contained (node: built-ins only):
  import only types from `shared/fleet.ts` in agent code; the build fails otherwise.
- The runner and the crontab writer are **removed** (4.0); the `tasks` /
  `task_runs` tables are retired (one-time JSON export at startup; migration
  4.1 drops them). Don't add code that writes to them.
- Schema changes: edit `shared/schema.ts`, `npm run db:generate`, commit
  the SQL + snapshot; never edit an applied migration.
- UI: PiDeck 2.0 design language — tokens in `client/src/index.css`,
  primitives in `components/ui`, `ConfirmDialog` for anything destructive.
  Keep 390 px free of horizontal scroll and axe clean (E2E checks both).
- Commit messages: conventional (`fix(scope): …`), say why. Don't bump the
  version, tag or deploy unless asked; releases are done from the CLI.

## Deploy (operator, CLI)

pm2 app `pitasker` runs `dist/index.js` from the production checkout;
building in that checkout deploys. See the rollout steps in the CHANGELOG
entry for the release. 4.0 adds no install step of its own: after deploying
the hub, apply any crontab changes you built with the snippet PiTasker
generated for you.
