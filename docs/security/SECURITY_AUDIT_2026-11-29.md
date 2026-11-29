# Security Audit — PiTasker — 2026-11-29

## 1. Executive summary

Overall risk is **low**. The audit confirmed two low-severity issues: dotenv variants were not all ignored, and task output could retain credentials in run history and service logs. Both were fixed on this branch. No production data or services were accessed, and no secret was found in the inspected tree or available `main` history.

| Severity | Found | Confirmed | Fixed | Deferred | Rejected |
|---|---:|---:|---:|---:|---:|
| Critical | 0 | 0 | 0 | 0 | 0 |
| High | 0 | 0 | 0 | 0 | 0 |
| Medium | 0 | 0 | 0 | 0 | 0 |
| Low | 2 | 2 | 2 | 0 | 0 |
| Info | 0 | 0 | 0 | 0 | 0 |

Manual actions: enable Dependabot security updates and private vulnerability reporting; require `check-and-test` and `e2e` in the `main` ruleset. No ROTATE REQUIRED item was found.

## 2. Scope & method

- Commit audited: `f342b7a`, fresh `main` clone. Fixes are on `security/audit-2026-11-29`.
- Covered: secrets, dependencies, authentication, authorization, injection/input handling, web, API, cryptography, infrastructure, CI/CD, logging and business logic. Twelve layers were reviewed by separate read-only auditors. A fresh independent verifier confirmed both findings and examined route coverage.
- Skipped: containers (no container build/deployment configuration in the repository); LLM/agent features (no model integration or model-driven tool execution).
- Tools: Node `24.22.3`, npm `11.14.1`, ShellCheck `0.11.0`; baseline `npm audit --omit=dev` reported zero vulnerabilities. `gitleaks`, `trufflehog`, `semgrep`, `osv-scanner`, `trivy`, `actionlint` and `zizmor` were unavailable. Manual source review covered the missing scanner areas.
- Test baseline: 24 files / 384 unit and database tests passed; 82 installer checks passed; all 48 E2E cases passed. The protected crontab hash matched after installer and E2E runs.
- Limitations: the available history was the fresh clone’s `main` history only; no live Firebase, reverse proxy, agent, database or filesystem configuration was inspected. Static review cannot prove external deployment behavior.

## 3. Architecture & trust boundaries

```mermaid
flowchart LR
  Browser -->|session and same-origin JSON| Hub[Express hub]
  Firebase -->|verified identity token| Hub
  Hub -->|queries| DB[(PostgreSQL)]
  Hub -->|line-preserving read and confirmed write| Cron[User crontab]
  Hub -->|bounded jobs| Jobs[Task processes]
  Jobs -->|capped stdout and stderr| Hub
  Hub -->|fixed-path bearer-token requests| Agents[Read-only agents]
  Agents -->|fixed argv collectors| Host[Host schedule and timer data]
  Operator -->|installer| Systemd[Agent and snapshot units]
```

The hub is the authentication and authorization boundary. It manages one operator account, task state, run history, crontab changes and fleet snapshots. Agents expose only authenticated read-only endpoints. The installer configures the agent and root-crontab snapshot services.

## 4. Findings

### [LOW] secrets-001 — Dotenv variants beyond the listed names are not ignored

- Location: `.gitignore`; CWE-540, OWASP A05:2021; confidence: confirmed.
- Evidence: exact rules covered `.env` and several named variants, but not `.env.test`.
- Impact: a contributor could accidentally stage an unlisted dotenv file containing credentials.
- Fix: ignore `.env.*` and retain `.env.example` as an explicit exception; add a regression test.
- Status: fixed in `12c1f90`.

### [LOW] logging-001 — Task output containing credentials is persisted and copied to service logs

- Location: `server/services/taskRunner.ts`, `server/routes/tasks.ts`; CWE-532, OWASP A09:2021; confidence: confirmed.
- Evidence: task stdout/stderr and a combined summary were retained without the existing redactor; a summary prefix was logged. The run detail API returned the complete stored row.
- Preconditions: an operator-configured task prints a credential. Run history and service logs remain limited to the authenticated operator or operating-system log readers.
- Fix: apply the existing redactor before retaining or logging output, and redact legacy run output when task/run APIs serve it. Output caps and retention behavior are unchanged.
- Status: fixed in `144f840`. Existing log files and database contents are not rewritten by the application update; review historical output under the operator’s normal retention process.

## 5. Route / endpoint access matrix

All `/api` routes use the global same-origin guard. All mutating routes require same-origin JSON. The three public authentication routes are intentional exceptions to session authentication.

| Method | Path | Auth required | Authorization check | Notes |
|---|---|---|---|---|
| GET | `/health`, `/healthz` | No | None | Minimal status and uptime. |
| GET | `/`, SPA routes, `/assets/*` | No | Static build only | Public landing and static assets. |
| POST | `/csp-report` | No | 8 KB JSON limit; logged fields stripped of newlines and capped | Public browser CSP reports when a static build is installed. |
| GET | `/api/auth/config` | No | Public configuration only | Same-origin middleware applies. |
| POST | `/api/auth/login` | No | Rate limited | Break-glass password login. |
| POST | `/api/auth/firebase-login` | No | Rate limited; server verifies identity and allowlist | Firebase ID token. |
| POST | `/api/auth/logout` | Yes | Session check | Destroys session. |
| GET | `/api/auth/me` | Yes | Session check | Signed-out 401 is expected. |
| POST | `/api/auth/change-password` | Yes | Session, current password, rate limit | Same-origin JSON. |
| GET | `/api/tasks`, `/api/tasks/export` | Yes | Task router guard | Export is read-only. |
| GET | `/api/tasks/:id` | Yes | Task router guard | Single-operator store. |
| GET | `/api/tasks/:id/runs` | Yes | Task router guard | Run metadata only. |
| GET | `/api/runs/:id` | Yes | Run router guard | Output redacted on read. |
| POST | `/api/tasks` | Yes | Task router guard and schema validation | May update crontab through diff flow. |
| PATCH | `/api/tasks/:id` | Yes | Task router guard and schema validation | May update crontab through diff flow. |
| DELETE | `/api/tasks/:id` | Yes | Task router guard | May update crontab through diff flow. |
| POST | `/api/tasks/:id/run` | Yes | Task router guard; one run per task | Bounded runner. |
| POST | `/api/tasks/:id/runner` | Yes | Task router guard | Crontab/scheduler transition. |
| POST | `/api/tasks/:id/toggle-system-managed` | Yes | Task router guard | Legacy route. |
| POST | `/api/import-cronjobs` | Yes | Explicit auth guard; bounded input | Import preview. |
| GET | `/api/scripts/check` | Yes | Explicit auth guard; bounded command | Read-only check. |
| GET | `/api/system-stats`, `/api/meta` | Yes | Explicit auth guard | Session required. |
| GET | `/api/crontab/` | Yes | Crontab router guard | Returns current crontab to operator. |
| POST | `/api/crontab/import`, `/api/crontab/export` | Yes | Crontab router guard | Writes require diff/hash flow. |
| GET | `/api/crontab/validate` | Yes | Crontab router guard | Validation only. |
| GET | `/api/crontab/backups` | Yes | Crontab router guard | Lists backups. |
| GET | `/api/crontab/backups/:name` | Yes | Crontab router guard and validated backup path | Read-only. |
| POST | `/api/crontab/backups/:name/restore` | Yes | Crontab router guard and expected hash | Diff before restore. |
| GET | `/api/fleet`, `/api/fleet/:host` | Yes | Fleet router guard; configured host IDs | Read-only. |
| GET | `/api/pitasker-logs/`, `/api/pitasker-logs/file` | Yes | Logs router guard; validated path, symlink refusal | Bounded tail; optional download. |
| GET/HEAD | `/api/agent/health`, `/api/agent/cron` | Bearer token | Timing-safe token comparison, failure limiter, exact path | Standalone agent; no query parameters or write endpoints. |

## 6. Dependency summary

`npm audit --omit=dev` found zero production vulnerabilities. No dependency changes were made on the security branch. Major upgrades remain for the separate Tier S refresh.

## 7. Positive observations

- `/api` authentication is tested route by route; mutations share the same-origin guard.
- Firebase verification checks signatures, revocation, verified email and allowlist membership. Passwords use bcrypt; login attempts are rate limited; sessions rotate at login and use secure cookie flags.
- Crontab documents preserve untouched lines, writes use stdin without a shell, and changes use a diff, expected hash, backup and read-back check.
- Job environments do not inherit the hub’s full process environment. Process groups are killed on timeout and output is capped.
- Agents use a hashed bearer token and fixed read-only route/tool allowlists. Fleet data is size-limited, validated and redacted before leaving the agent.
- Logs routes require authentication, validate filenames, reject symlinks and apply retention policy.
- CI actions are SHA-pinned and workflow permissions are read-only by default.

## 8. Recommendations beyond this PR

- Set `persist-credentials: false` on CI checkout steps to reduce token exposure to later job commands.
- Enable the repository settings listed under manual actions and require both CI jobs on `main`.
- Review historical run output and service logs using normal operator retention procedures; rotate credentials only if actual exposure is confirmed.

## 9. Out-of-scope observations

- No confirmed security issue was found in the reviewed deployment templates. Live systemd, firewall, proxy and agent settings were not inspected.
- The GitHub ruleset currently has no required status checks; this is a settings change for the operator.

## Appendix A — Rejected findings

None.

## Appendix B — Raw tool output summary

- Unit and database tests: 384 passed across 24 files.
- E2E: 48 passed.
- Installer: 82 passed.
- ShellCheck, typecheck, lint, theme-token check, build and agent build passed.
- Production dependency audit: zero vulnerabilities.
- No actual repository/history secret was detected. Test fixtures contain synthetic values.

## Post-fix verification and concurrent crontab edit

- Post-fix gates passed: check, lint, 387 unit/database tests across 26 files, theme-token check, ShellCheck, 82 installer checks, build, agent build, all 48 E2E cases, and `npm audit --omit=dev` with zero vulnerabilities.
- The operator verified that the earlier hash difference came from a separate, legitimate additive crontab edit. The approved baseline was re-recorded before resuming. The audit did not write or restore the crontab.
- Full crontab copies were saved before the resumed E2E and dependency-audit runs. The hash remained stable through both runs; no concurrent edit required classification during those checks.
