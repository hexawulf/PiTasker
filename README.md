# PiTasker

[![CI](https://github.com/hexawulf/PiTasker/actions/workflows/ci.yml/badge.svg)](https://github.com/hexawulf/PiTasker/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/hexawulf/PiTasker?label=release&color=brightgreen)](https://github.com/hexawulf/PiTasker/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](.nvmrc)

A read-only web UI for the crontabs of a small Linux fleet (built for a
Raspberry Pi, runs on any Linux host). See every crontab and systemd timer on
every host, and build a new crontab with the **Crontab Builder**. PiTasker
never writes a crontab and never runs a job: it gives you the file, a
hash-checked install snippet or a list of changes, and you install it.

Live site: [https://pitasker.dev](https://pitasker.dev)

Try the [public synthetic demo](https://pitasker.dev/demo) (after Quick start it
is also at `http://localhost:5007/demo` on your own install). It shows sample
data and a four-agent fleet; it makes no API requests and does not connect to
your host.

![PiTasker — Crontab Builder (light theme, demo data)](docs/screenshots/tasks.png)

## Features

- **Read-only everywhere (Invariant R).** PiTasker reads crontabs with
  `crontab -l` and nothing else. It has no scheduler, no runner and no
  crontab writer, and guard tests fail if one comes back. You decide what
  goes on a node, and you install it there.
- **Crontab Builder** (the Tasks tab):
  - Pick a node and owner (`zk` / `root`) and the live crontab opens as
    editable rows (jobs, env lines, comments, blank lines), or start a new
    blank one. An unchanged file round-trips byte for byte, and an edit
    rewrites only the part of the line you changed.
  - Two views of the same rows. **Jobs** (the default) folds the leading
    comments into one *File header* row, groups jobs under their
    `# ── Section ──` comments, shows the comments above a job as its
    description, and collapses each job to name · schedule · next run.
    **All lines** is the flat row editor. The view is display only: the file
    is the same either way.
  - Each job has a **When builder** (every N minutes, hourly, daily, weekly,
    monthly, yearly, or the raw fields) and a **command composer**. The
    composer has a script picker that shows each script's bin.git status,
    plus toggles for `>> ~/logs/<name>.log 2>&1`, `flock -n`,
    `kuma-push-run.sh`, `nice`/`ionice` and `timeout`.
  - Rows can be enabled or disabled, reordered, duplicated, copied to
    another node's draft, or deleted.
- **Drafts**: one per node and owner, saved on the hub with the hash of the
  crontab they were built from. They survive a reload or another browser
  and never reach a node.
- **Preview, Diff vs live, a 24 h timeline and Lint.**
  - The timeline shows when every job fires and marks minutes where more
    than three jobs fire together.
  - Lint gives advice and never blocks. It flags:
    - a script that is missing, outside `~/bin`, not committed or dirty in bin.git
    - an unescaped `%`
    - no log, or a log outside `~/logs/`
    - `@reboot`
    - duplicate lines
    - the same script at overlapping times without `flock`
    - a secret-looking value
- **Output, for you to install:**
  - **Download** `<node>-<owner>-crontab-<YYYYMMDD-HHMM>.txt`, or **Copy** the text.
  - **Install snippet**: one block to paste into bash or zsh on the node.
    It refuses if the live crontab is not the one you loaded. Otherwise it
    backs up to `~/backups/crontab-<ts>.bak`, shows the diff, installs with
    `crontab <file>` (`sudo crontab -u root <file>` for root) only after you
    answer `y`, and prints the new hash.
  - **Changes only**: a list of add / replace line n / delete line n edits
    for `crontab -e`.
- **Verify loop**: the draft waits for your install. When the node's next
  snapshot holds the new file, the Builder shows **Installed ✓** and closes
  the draft.
- **Locked rows**: agents redact secrets before anything leaves the node, so
  a line that holds `[REDACTED]` can be seen but not edited. Full-file output
  is off while one exists; use Changes only, or move the secret into a file
  the script sources.
- **Fleet view.** One page for every crontab, `/etc/crontab`,
  `/etc/cron.d/*`, `cron.{hourly,daily,weekly,monthly}` and systemd timer on
  every host, in each host's own time zone, with hints: *same job on two
  hosts*, *script not in bin.git*, *bin replica differs*, *disabled*. Each
  host links to the Builder for its crontabs.
- **Sign-in**: Google (Firebase Auth) limited to an email allowlist, with a
  local username and password kept as the break-glass fallback.
- **Public landing page** on `/` for signed-out visitors.
- **UI**: light and dark themes, works at 390 px, keyboard shortcuts
  (`?` lists them), axe-checked pages, and an About dialog with a one-line
  diagnostics string for bug reports.

![PiTasker — Builder panels: preview, diff, timeline, lint and output (demo data)](docs/screenshots/builder-panels.png)

![PiTasker — Fleet view (demo data)](docs/screenshots/fleet.png)

<details>
<summary>Dark theme and 390 px</summary>

![PiTasker — Crontab Builder (dark theme, demo data)](docs/screenshots/tasks-dark.png)

![PiTasker — Crontab Builder at 390 px (light)](docs/screenshots/tasks-390.png) ![PiTasker — Crontab Builder at 390 px (dark)](docs/screenshots/tasks-390-dark.png)

</details>

## How it works

```mermaid
flowchart LR
    Browser[Browser] -->|HTTPS| Proxy[Reverse proxy]
    Proxy --> Hub[PiTasker hub · Express 5 · React 19]
    Hub -->|sessions · drafts| PG[(PostgreSQL)]
    Hub -->|crontab -l only| Cron[Hub's crontab]
    Hub -.->|optional verified sign-in| Firebase[Firebase Auth]
    Hub -->|read-only GET · bearer token| Agents[PiTasker agents · LAN or tunnel]
    Browser -->|download · copy · install snippet| You[You, on the node]
    You -->|crontab file, after y| Node[Node's crontab]
```

The browser talks only to the hub. The hub reads its own crontab with
`crontab -l` and calls the agents on fixed, read-only routes. The Builder's
output goes to you, not to a node. Firebase is used only for optional Google
sign-in. The public demo uses local fixtures and bypasses the API.

- The **hub** is one Node process: the React SPA, the API and the fleet hub.
  It reads its own host in-process.
- An **agent** is one bundled file (`dist/agent.mjs`, Node built-ins only)
  with two routes: `GET /api/agent/health` and `GET /api/agent/cron`. It runs
  as an unprivileged user without sudo; root's crontab comes from a
  root-owned snapshot unit. Design notes:
  [docs/plans/2.1-fleet-view.md](docs/plans/2.1-fleet-view.md) and
  [docs/plans/4.0-crontab-builder.md](docs/plans/4.0-crontab-builder.md).

## Quick start

Needs Node 22+ and PostgreSQL. PiTasker reads the user's crontab with `crontab -l`.

```bash
npm ci
cp .env.example .env        # PORT, DATABASE_URL, SESSION_SECRET (openssl rand -hex 32), …
npm run db:migrate          # creates or upgrades the schema
npm run db:seed             # first install only: creates "admin" (random password printed once,
                            # or PITASKER_ADMIN_PASSWORD)
npm run build
pm2 start ecosystem.config.cjs && pm2 save
```

The server refuses to start while migrations are pending.

## Configuration

Every setting is in [.env.example](.env.example), with its default. The main ones:

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | Where the hub listens (default host `0.0.0.0`; `127.0.0.1` behind a local nginx) |
| `DATABASE_URL`, `SESSION_SECRET` | PostgreSQL and the session secret (32+ characters) |
| `PITASKER_ORIGIN` | The public origin; state-changing requests from another origin are refused |
| `CSP_ENFORCE` | `true` enforces the CSP (otherwise Report-Only, logged as `[csp]` lines) |
| `PITASKER_TZ` | The time zone the hub shows its own schedules in (default: the host's) |
| `PITASKER_BIN_DIR` | Where cron-invoked scripts should live (lint warns otherwise) |
| `PITASKER_CRON_JOURNAL` | `on`: read the cron journal for the last start of a job |
| `FIREBASE_*` | Google sign-in: `FIREBASE_ENABLED`, the service account path, `FIREBASE_ALLOWED_EMAILS` and the public client keys |
| `PITASKER_HOSTS`, `PITASKER_HOST_TOKEN_<ID>` | Fleet agents (`id=http://ip:5017,…`) and one token each |

## Fleet agents

1. `npm run build:agent` on the hub.
2. Copy `dist/agent.mjs`, `scripts/install-agent.sh` and `deploy/` to the host
   (the installer renders the systemd units from `../deploy/`).
3. `scripts/install-agent.sh --dry-run --bind <lan-or-tunnel-ip> --ufw-allow-from <hub-ip> --bundle ~/agent.mjs`,
   then without `--dry-run`. See `--help` for `--update`, `--rollback`,
   `--uninstall` and `--root-snapshot-only` (for the hub).
4. Move the printed token to the hub's `.env` as `PITASKER_HOST_TOKEN_<ID>`
   and add the host to `PITASKER_HOSTS`.

## Development and tests

```bash
npm run dev                 # tsx server/index.ts
npm run check               # tsc
npm run lint                # eslint (recommended rule sets)
npm run check:theme         # UI colours only from the --pi-* tokens
npm test                    # vitest; DB suites need PITASKER_TEST_PG_URL (admin URL, creates pitasker_test_*)
npm run test:e2e            # Playwright against a scratch build on :5027 + fixture fleet agents
npm run test:install        # the agent installer, with stubs (no root, no real /etc)
npm run check:shell         # shellcheck
PITASKER_SCREENSHOT_HOSTNAME=alpha npm run screenshots
                            # the README screenshots (desktop + 390 px, light + dark) from the
                            # E2E harness and demo data, with a neutral host name
```

Tests never touch the real crontab, database or system:
- A fake `crontab` is first on `PATH`, and the crontab code refuses to run under vitest or E2E without it.
- `server/db.ts` accepts only `pitasker_test_*` / `pitasker_e2e*` databases in a test run.
- The fleet collector refuses the real `systemctl`, `journalctl`, `timedatectl` and `/etc` in tests. Fakes come from `tests/fakes/`, fixture hosts from `tests/fixtures/fleet/`.
- The install snippet is tested by pasting it into a real interactive bash and zsh on a pseudo-terminal, against the fake crontab, with a scratch `HOME`.
- After every E2E run, a global teardown checks that the hub process called the fake crontab with `-l` only.

CI runs all of the above on every pull request.

## Deployment

PiTasker runs under pm2 (`ecosystem.config.cjs`, settings in `.env`) behind
a reverse proxy that terminates TLS (Express trusts one proxy hop). To
update: pull, `npm ci`, `npm run db:migrate`, `npm run build`,
`pm2 restart pitasker`. Release notes, and upgrade steps where a release
needs them, are in the [Changelog](CHANGELOG.md).

## Security

**Invariant R: PiTasker never writes a crontab and never runs a job
command.** Nothing in `server/` writes a crontab, imports a scheduler or runs
a job, and guard tests prove it:
- Static scans: no `node-cron`, and `child_process` only in `server/fleet/tools.ts`.
- `runTool` allows only read-only argv (only `crontab -l` for crontab), with tests for every refused form.
- A suite-wide spy fails any other `crontab` call in the test process.
- An exact allowlist of non-GET `/api` routes: password and Google login, logout, password change, and the drafts.

What reaches a node is text that you read, then paste and confirm there.

- Login on every `/api` route except the login endpoints and the public auth
  config; a test walks the router to enforce it.
- Session cookie `pitasker.sid`: Secure, HttpOnly, SameSite=Lax, a new
  session id at login. State-changing requests must be same-origin JSON.
- Login and password changes are rate-limited (10 per 10 min per client).
- Helmet headers and a CSP with hashes of the inline scripts; Firebase hosts
  only when Google sign-in is on.
- Passwords: at least 12 characters, not the username; a change logs out the
  other sessions.
- Fleet agents: GET only, a bearer token stored as SHA-256, no sudo (empty
  capability bounding set). Secrets are redacted on the agent, fail-closed:
  `$(…)`/backtick/quoted values and any variable whose name ends in a secret
  word become `[REDACTED]`, and such a line is locked in the Builder.
- The install snippet refuses unless the live crontab hashes to the one you
  built from, and installs only after you answer `y`.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Project layout

```
client/src/        React SPA (pages: tasks = the Builder, fleet, logs, settings);
                   lib/builder.ts (rows ⇄ text), lib/output.ts (download, snippet,
                   changes only), lib/lint.ts (lint + timeline data)
server/app.ts      Express app factory (routes, session, CSRF guard, CSP)
server/routes/     API routes; http.ts holds the shared handler helpers
server/crontab/    document.ts (line-preserving parser), store.ts (crontab -l), sync.ts
                   (read-only task ⇄ line lookups), cache.ts
server/routes/     drafts.ts (the Builder's drafts: the only new write routes)
server/services/   cronSeen.ts, firebase-auth.ts, legacyExport.ts, logRetentionService.ts
server/fleet/      collector.ts (one host's snapshot), hub.ts (agents, saved snapshots),
                   hosts.ts, hints.ts, redact.ts, tools.ts (execFile, test guards)
server/agent/      the agent → dist/agent.mjs; deploy/ holds its systemd units
shared/            cron.ts (validation, descriptions, next runs), when.ts (the When
                   builder), schema.ts (tables), fleet.ts (snapshot schema),
                   fleet-view.ts (source labels & keys)
migrations/        drizzle SQL; scripts/migrate*.mjs apply them
tests/             unit/ (vitest), e2e/ (Playwright), install/, fakes/, fixtures/,
                   setup/ (crontab spy, pty paste driver), screenshots/
docs/plans/        2.0, 2.1 fleet view, 3.2 fleet edit (superseded), 4.0 Crontab Builder
```

## Roadmap

- **4.1**: drop the retired `tasks` / `task_runs` tables (4.0 exports them
  once to `legacy-tasks-<ts>.json`).
- Writes stay out: fleet editing through the agents was cancelled for 4.0.
  The Builder's output is what you install.

## License

MIT — see [LICENSE](LICENSE).
