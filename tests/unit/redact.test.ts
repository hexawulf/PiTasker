// Redaction on the agent before anything leaves the host (fleet view).
// The PiDeck cases are copied unchanged (same rules, same false positives);
// the crontab cases are PiTasker's own.
import { describe, expect, it } from "vitest";
import { REDACTED, redactCronLine, redactEnv, redactLine } from "../../server/fleet/redact";

const R = REDACTED;

describe("redactLine: secrets are replaced", () => {
  it.each([
    // Authorization headers (whole value, any scheme)
    ["Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", `Authorization: ${R}`],
    ["> authorization: Basic dXNlcjpwYXNz", `> authorization: ${R}`],
    ['{"headers":{"Authorization":"Token abc123def456"}}', `{"headers":{"Authorization":"${R}"}}`],
    ["Proxy-Authorization: Digest username=x", `Proxy-Authorization: ${R}`],
    // Bearer anywhere
    ["curl -H 'x: Bearer ghp_1234567890abcdef' https://api", `curl -H 'x: Bearer ${R}' https://api`],
    ["token type bearer AbC.dEf-123_456", `token type bearer ${R}`],
    // key = / : value
    ["password=hunter22", `password=${R}`],
    ["DB_PASSWORD: s3cr3t!", `DB_PASSWORD: ${R}`],
    ["passwd = abc123", `passwd = ${R}`],
    ["login ok token=abcd1234 user=ops", `login ok token=${R} user=ops`],
    ["GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxx", `GITHUB_TOKEN=${R}`],
    ["access_token: ya29.a0AfH6SMB", `access_token: ${R}`],
    ["client_secret=AbC123&grant_type=x", `client_secret=${R}&grant_type=x`],
    ["api_key=12345abcdef", `api_key=${R}`],
    ["X-Api-Key: 0123456789", `X-Api-Key: ${R}`],
    ["apikey:abc", `apikey:${R}`],
    ['{"password": "p@ss word", "user": "ops"}', `{"password": "${R}", "user": "ops"}`],
    ["secret='xyz'", `secret='${R}'`],
    ["token=\"a b c\" next", `token="${R}" next`],
    ["GET /cb?code=1&state=2&token=QWERTY HTTP/1.1", `GET /cb?code=1&state=2&token=${R} HTTP/1.1`],
    // URL credentials
    ["postgres://pideck:CHANGE_ME@localhost:5432/pideck", `postgres://pideck:${R}@localhost:5432/pideck`],
    ["fetching https://user:p4ss@example.org/repo.git", `fetching https://user:${R}@example.org/repo.git`],
    // CLI flags & standalone token prefixes
    ["mytool --password supersecret --host localhost", `mytool --password ${R} --host localhost`],
    ["cli --api-key 'sk-12345' run", `cli --api-key '${R}' run`],
    ["curl -u admin:hunter2 https://example.org", `curl -u admin:${R} https://example.org`],
    ['curl -u "alice:secret!" https://example.org', `curl -u "alice:${R}" https://example.org`],
    ["curl --user 'bob:s3cr3t' https://example.org", `curl --user 'bob:${R}' https://example.org`],
    ["echo ghp_0123456789abcdefghij0123456789abcdef", `echo ${R}`],
    ["echo sk-ant-api03-0123456789abcdefghij012345", `echo ${R}`],
    ["SLACK_WEBHOOK=https://hooks.slack.com/services/T1/B2/X3 notify", `SLACK_WEBHOOK=${R} notify`],
  ])("%s", (input, expected) => {
    expect(redactLine(input).text).toBe(expected);
  });

  it("counts every replaced span", () => {
    const r = redactLine("password=a1 token=b2 postgres://u:p@h/db Authorization: Bearer zzzzzzzz");
    expect(r.count).toBe(4);
    expect(r.text).not.toMatch(/a1|b2|:p@|zzzzzzzz/);
  });

  it("a password without a URL user is caught when its key names it", () => {
    expect(redactLine("REDIS_PASSWORD=onlypass").text).toBe(`REDIS_PASSWORD=${R}`);
  });
});

describe("redactLine: false positives stay untouched", () => {
  it.each([
    "Sep 29 08:12:01 alpha sshd[123]: Failed password for invalid user admin from 1.2.3.4 port 22",
    "Sep 29 08:12:01 alpha sshd[123]: Accepted publickey for user from 198.51.100.10",
    "pam_unix(sshd:auth): authentication failure; logname= uid=0",
    "openai usage: max_tokens=512 prompt_tokens: 12 completion_tokens: 30",
    "token_count: 3, tokens=7",
    "tokenizer=bert-base loaded",
    "password changed for user admin",
    "secret: false",
    "require_password=true",
    "api_key: null",
    "token=${GITHUB_TOKEN}",
    'password=""',
    "password: ********",
    "The bearer of this letter",
    "Bearer ok", // too short to be a token
    "http://example.org:8080/path?q=1",
    "ssh user@198.51.100.20",
    "email ops@example.org sent",
    "[sonarr] Info: Series refresh complete (token bucket: 5/10)",
    "2026-09-29T08:12:01Z INFO radarr: Import complete, keys=3",
  ])("%s", (line) => {
    const r = redactLine(line);
    expect(r.text).toBe(line);
    expect(r.count).toBe(0);
  });
});

describe("crontab additions", () => {
  it.each([
    ["API_KEY=abc123 /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ["HOOK_AUTH=s3cret /home/user/bin/notify --quiet", `HOOK_AUTH=${R} /home/user/bin/notify --quiet`],
    ["FILEN_PASS='a b' rclone sync x y", `FILEN_PASS='${R}' rclone sync x y`],
    ["curl -fsS https://hc-ping.com/x -H 'Authorization: Bearer abcdefgh123'", `curl -fsS https://hc-ping.com/x -H 'Authorization: ${R}'`],
    ["pg_dump postgres://pitasker:hunter2@localhost/pitasker > /tmp/x", `pg_dump postgres://pitasker:${R}@localhost/pitasker > /tmp/x`],
  ])("%s", (input, expected) => expect(redactLine(input).text).toBe(expected));

  it.each([
    "PATH=/home/user/bin:/usr/bin /home/user/bin/x",
    "MAILTO=ops@example.org",
    "LOG_KEYS=3 /home/user/bin/x", // name doesn't END in a secret word
    "*/5 * * * * /home/user/bin/status-poll >> /home/user/logs/x.log 2>&1",
    "0 3 * * * /home/user/bin/report --date \"$(date +\\%F)\"",
    "RESTIC_PASSWORD_FILE=/home/user/.config/restic/pw restic backup",
  ])("untouched: %s", (line) => expect(redactLine(line).text).toBe(line));

  it.each([
    // 4.0 B0 review r3: no command substitution is trusted as a "lookup" any
    // more (the r1–r3 allowlist kept leaking). A secret-named value is
    // redacted whatever it looks like, exactly as in 3.x.
    ['HC_TOKEN="$(cat /home/user/.hc-token)" /home/user/bin/x', `HC_TOKEN="${R}" /home/user/bin/x`],
    ["API_KEY=$(cat ~/.api-key) /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ['HC_TOKEN="$(pass show healthcheck/token)"', `HC_TOKEN="${R}"`],
    // r3 F1: a key=value secret inside a substitution
    [
      "0 3 * * * DB_PASSWORD=$(gpg --batch --pinentry-mode loopback --passphrase=hunter2 -d ~/.pw.gpg) /home/user/bin/backup",
      `0 3 * * * DB_PASSWORD=${R} /home/user/bin/backup`,
    ],
    // a value is one run of tokens: quotes inside a substitution, nesting, backticks, bare names
    ['DB_PASSWORD="$(gpg --passphrase="hunter2" -d f)" /home/user/bin/x', `DB_PASSWORD=${R} /home/user/bin/x`],
    ["API_KEY=$(a $(b $(c hunter2))) /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ["API_KEY=$(a $(b $(c $(d hunter2)))) /home/user/bin/x", `API_KEY=${R}`],
    ["API_KEY=`printf hunter2` /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ["API_KEY=$(cat f)hunter2 /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ["TOKEN=hunter2 /home/user/bin/x", `TOKEN=${R} /home/user/bin/x`],
    ["AUTH=hunter2 /home/user/bin/x", `AUTH=${R} /home/user/bin/x`],
    ["/home/user/bin/x --password $(cat f) --verbose", `/home/user/bin/x --password ${R} --verbose`],
    ['{"token": "$(cat f)", "n": 1}', `{"token": "${R}", "n": 1}`],
    // F1 (A6 round 1): a substitution must not shield a literal
    ["API_KEY=$(true)abc123 /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ['HC_TOKEN="$(cat /f) hunter2 $(date)"', `HC_TOKEN="${R}"`],
    ['DB_PASSWORD="$(echo hunter2)"', `DB_PASSWORD="${R}"`],
    // no substitution is trusted, whatever its command
    ["API_KEY=$(printf abc123def) /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    // F2 (A6 round 2): chained commands, here-strings, quoted bodies: all redacted whole
    ['DB_PASSWORD="$(cat ~/.pw 2>/dev/null || echo hunter2)"', `DB_PASSWORD="${R}"`],
    ['API_KEY="$(base64 -d <<<aHVudGVyMg==)"', `API_KEY="${R}"`],
    ['HC_TOKEN="$(date +hunter2)"', `HC_TOKEN="${R}"`],
    ['DB_PASSWORD="$(gpg --decrypt \'~/.pw.gpg\')"', `DB_PASSWORD="${R}"`], // quotes inside the body
  ])("redacted: %s", (input, expected) => expect(redactLine(input).text).toBe(expected));

  it("env lines: secret names lose the whole value", () => {
    expect(redactEnv("HC_TOKEN", "abc")).toBe(R);
    expect(redactEnv("DB_PASSWORD", '"p w"')).toBe(R);
    expect(redactEnv("WEBHOOK_AUTH", "s3cr3t")).toBe(R);
    expect(redactEnv("SLACK_WEBHOOK", "https://hooks.slack.com/services/T/B/X")).toBe(R);
    expect(redactEnv("SESSION_COOKIE", "sid=123")).toBe(R);
    expect(redactEnv("API_CREDENTIAL", "cred123")).toBe(R);
    expect(redactEnv("API_KEY", "")).toBe("");
    // no substitution is trusted: a secret-named value is always redacted (3.x behaviour)
    expect(redactEnv("HC_TOKEN", '"$(cat /home/user/.hc-token)"')).toBe(R);
    expect(redactEnv("DB_PASSWORD", "$(pass show db)")).toBe(R);
    expect(redactEnv("DB_PASSWORD", "$(echo hunter2)")).toBe(R);
    expect(redactEnv("PATH", "/usr/bin:/bin")).toBe("/usr/bin:/bin");
    // A6 r5 minor 2: a non-secret env name still gets the crontab name rule on its value
    expect(redactEnv("NOTIFY_ARGS", "hook_auth=s3cret")).toBe(`hook_auth=${R}`);
    expect(redactEnv("NOTIFY_ARGS", "--auth: s3cret -v")).toBe(`--auth: ${R} -v`);
    expect(redactEnv("MAILTO", '""')).toBe('""');
    expect(redactEnv("BACKUP_URL", "https://u:p4ss@h/x")).toBe(`https://u:${R}@h/x`);
  });
});

describe("redactCronLine (4.0: comments leave the node; jobs get the same name rule)", () => {
  it.each([
    // r3 F2: commented-out secrets, any case, spaces around "="
    ["#db_pass=hunter2", `#db_pass=${R}`],
    ["# HOOK_AUTH = s3cret", `# HOOK_AUTH = ${R}`],
    ["#restic_key=abc", `#restic_key=${R}`],
    ["#slack_webhook=https://hooks.slack.com/services/T0/B0/XXXX", `#slack_webhook=${R}`],
    ["# export DB_PASSWORD='p w'", `# export DB_PASSWORD='${R}'`],
    ["# old: api.secret=zzz9 (rotated)", `# old: api.secret=${R} (rotated)`],
    ["#0 3 * * * --auth=xyz /home/user/bin/x", `#0 3 * * * --auth=${R} /home/user/bin/x`],
    ['#HC_TOKEN="$(cat /home/user/.hc-token)"', `#HC_TOKEN="${R}"`],
    // A6 r4 minor 2: `name: value` too
    ["#db_pass: hunter2", `#db_pass: ${R}`],
    ["# HOOK_AUTH: s3cret", `# HOOK_AUTH: ${R}`],
    // A6 r5 minor 1: an unclosed quote fails closed (runs to the end of the line)
    ['# DB_PASSWORD="hunter2', `# DB_PASSWORD=${R}`],
    ["#db_pass='hunter2", `#db_pass=${R}`],
    ['0 3 * * * API_KEY="hunter2 /home/user/bin/x', `0 3 * * * API_KEY=${R}`],
    // A6 r4 minor 1: an active job gets the same rule as its disabled form
    ["0 3 * * * db_pass=hunter2 /home/user/bin/x", `0 3 * * * db_pass=${R} /home/user/bin/x`],
    ["#0 3 * * * db_pass=hunter2 /home/user/bin/x", `#0 3 * * * db_pass=${R} /home/user/bin/x`],
    // the generic rules still apply
    ["# curl -u ops:hunter2 https://example.org", `# curl -u ops:${R} https://example.org`],
    // B0 r6 minor 1: an escaped quote inside a quoted value is part of the token — the tail never leaks
    ['# DB_PASSWORD="ab\\"cd efgh"', `# DB_PASSWORD=${R}`],
    ["#db_pass='ab\"cd efgh'", `#db_pass='${R}'`],
    // B0 r6 minor 2: a JSON-style quoted key gets the name rule too
    ["0 3 * * * curl -d '{\"hook_auth\":\"s3cret\"}' https://example.org", `0 3 * * * curl -d '{"hook_auth":"${R}"}' https://example.org`],
    ["#{\"hook_auth\":\"s3cret\"} rotated", `#{"hook_auth":"${R}"} rotated`],
    ["#{\"token\":\"s3cret\"} rotated", `#{"token":"${R}"} rotated`],
  ])("redacted: %s", (input, expected) => expect(redactCronLine(input)).toBe(expected));

  it.each([
    "# PITASKER_ID: 3f2a",
    "# m h dom mon dow command",
    "# Keys are rotated monthly; see the runbook",
    "*/5 * * * * /home/user/bin/status-poll >> /home/user/logs/x.log 2>&1",
    "0 4 * * * ssh -o StrictHostKeyChecking=no backup@host true",
    "#db_pass=",
    "# API_KEY=${API_KEY}",
    "",
  ])("untouched: %s", (line) => expect(redactCronLine(line)).toBe(line));
});
