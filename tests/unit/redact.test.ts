// Redaction on the agent before anything leaves the host (fleet view).
// The PiDeck cases are copied unchanged (same rules, same false positives);
// the crontab cases are PiTasker's own.
import { describe, expect, it } from "vitest";
import { REDACTED, redactEnv, redactLine } from "../../server/fleet/redact";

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
    // a command substitution is a lookup, not a literal secret
    "HC_TOKEN=\"$(cat /home/user/.hc-token)\" /home/user/bin/x",
    "API_KEY=$(cat ~/.api-key) /home/user/bin/x",
    'HC_TOKEN="$(pass show healthcheck/token)"',
  ])("untouched: %s", (line) => expect(redactLine(line).text).toBe(line));

  it.each([
    // F1 (A6 round 1): a substitution must not shield a literal
    ["API_KEY=$(true)abc123 /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    ['HC_TOKEN="$(cat /f) hunter2 $(date)"', `HC_TOKEN="${R}"`],
    ['DB_PASSWORD="$(echo hunter2)"', `DB_PASSWORD="${R}"`],
    // the substitution command is not on the lookup allowlist
    ["API_KEY=$(printf abc123def) /home/user/bin/x", `API_KEY=${R} /home/user/bin/x`],
    // F2 (A6 round 2): no shell metacharacters in a lookup, and only commands that read a secret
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
    // a lookup is not a secret: the value stays (as a command substitution)
    expect(redactEnv("HC_TOKEN", '"$(cat /home/user/.hc-token)"')).toBe('"$(cat /home/user/.hc-token)"');
    expect(redactEnv("DB_PASSWORD", "$(pass show db)")).toBe("$(pass show db)");
    // a literal smuggled into the command is not a lookup: redacted, as before 4.0
    expect(redactEnv("DB_PASSWORD", "$(echo hunter2)")).toBe(R);
    expect(redactEnv("PATH", "/usr/bin:/bin")).toBe("/usr/bin:/bin");
    expect(redactEnv("MAILTO", '""')).toBe('""');
    expect(redactEnv("BACKUP_URL", "https://u:p4ss@h/x")).toBe(`https://u:${R}@h/x`);
  });
});
