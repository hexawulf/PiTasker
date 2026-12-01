# CLAUDE.md

Read [AGENTS.md](AGENTS.md) first — it has the commands and the rules
(never the real crontab or database in tests; **read-only everywhere**:
no crontab writes, no scheduler, no job execution, and guard tests that
fail if that changes; every `/api` route authenticated). The plan for 4.0
is [docs/plans/4.0-crontab-builder.md](docs/plans/4.0-crontab-builder.md).
