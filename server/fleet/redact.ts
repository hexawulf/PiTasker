// Redaction for the fleet view (docs/plans/2.1-fleet-view.md › Security).
// Copied from PiDeck (server/services/agent-logs/redact.ts, same rules and
// the same false-positive list in tests/unit/redact.test.ts), plus crontab
// and CLI/token rules. Runs on the agent (and in the hub's local collector)
// before a command, line or env value leaves the host. Always on.
//
//   Authorization: <anything to end of line>    → Authorization: [REDACTED]
//   Bearer <token>                              → Bearer [REDACTED]
//   <…password|passwd|token|secret|api_key> = / : <value>   (incl. JSON "key": "value")
//                                               → key=[REDACTED]
//   --password / --token / --api-key / --secret <value>
//                                               → --flag [REDACTED]
//   -u / --user user:pass                       → -u user:[REDACTED]
//   ghp_… / github_pat_… / sk-… / xoxb-…        → [REDACTED]
//   scheme://user:pass@host                     → scheme://user:[REDACTED]@host
//
//   NAME_KEY=value / FOO_AUTH=value (upper-case env assignment, e.g. before a
//   command: "API_KEY=abc /home/user/bin/x")   → NAME_KEY=[REDACTED]
//
// Deliberately *not* matched (tests/unit/redact.test.ts): "Failed password
// for root" (no value), max_tokens=512 / token_count: 3 (the key doesn't
// end in a secret word), tokenizer=…, "secret: false|true|null" style flags.
//
// Crontab env lines (redactEnv): a name ending in KEY|TOKEN|SECRET|PASS|
// PASSWORD|AUTH|CREDENTIAL|CREDENTIALS|COOKIE|WEBHOOK gets its whole value
// replaced; other values go through redactLine (e.g. a URL with credentials).

export const REDACTED = "[REDACTED]";

type Rule = { name: string; re: RegExp; replace: (...m: string[]) => string };

// Values we never treat as secrets: flags and placeholders, and — 4.0 — a
// single command substitution that only READS the secret from a file or a
// store (cat/pass/gpg/…). The output is computed on the host at run time and
// never leaves it as a literal, so the substitution is a lookup. Everything
// else fails closed and is redacted exactly as before:
//   - a literal after or between substitutions: `$(true)abc123`,
//     `"$(cat /f) hunter2 $(date)"`
//   - a literal inside the body: `$(echo hunter2)`, `$(date +hunter2)`
//   - shell metacharacters, so a second command can echo a literal:
//     `cat ~/.pw 2>/dev/null || echo hunter2`, `base64 -d <<<aGVsbG8=`
//   - quotes in the body, nested parens, or any command outside the
//     read-only allowlist (`base64`, `date`, `hostname`, `printf`, …)
const HARMLESS_RE = /^(true|false|null|none|nil|undefined|yes|no|on|off|\*+|x+|\[redacted\]|<redacted>|redacted|\$\{?[a-z_][a-z0-9_]*\}?|%s)$/i;

/** Commands that read a secret from a file or store. None of them can be made to print a literal given as an argument. */
const LOOKUP_CMDS = new Set(["cat", "head", "pass", "gpg", "sops", "secret-tool", "vault"]);

/** Exactly one command substitution, no nested parens. */
const SUBST_RE = /^\$\(([^()]*)\)$/;

/** Shell metacharacters in a substitution body: they can chain a command that echoes a literal (`||`, `;`, `<<<` …). */
const SUBST_META = /[;&|<>`\n\r]/;

/** Is this value never a secret? Placeholders, and allowlisted read-only lookups. */
export function isHarmless(value: string): boolean {
  if (HARMLESS_RE.test(value)) return true;
  const m = SUBST_RE.exec(value);
  if (!m) return false;
  const body = m[1].trim();
  if (SUBST_META.test(body)) return false;
  const first = body.split(/\s+/)[0] ?? "";
  const cmd = first.replace(/^.*\//, "");
  return !body.includes('"') && !body.includes("'") && LOOKUP_CMDS.has(cmd);
}

const RULES: Rule[] = [
  {
    // Upper-case env assignments whose name ends in a secret word (crontab
    // commands often start with them). Before key-value, which would leave
    // *_AUTH / *_KEY (without API_) alone. An unquoted value may be a command
    // substitution with spaces: API_KEY=$(cat ~/.api-key) is a lookup, not a
    // literal, so it is matched as one token and kept by isHarmless().
    name: "env-assignment",
    re: /\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS|PASSWORD|PASSWD|AUTH|CREDENTIAL|CREDENTIALS|COOKIE|WEBHOOK))(=)("[^"\r\n]*"|'[^'\r\n]*'|\$\([^()]*\)(?=$|[\s;&|])|[^\s"';&|]+)/g,
    replace: (m, key, sep, value) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
      const inner = quote ? value.slice(1, -1) : value;
      return inner === "" || isHarmless(inner) ? m : `${key}${sep}${quote}${REDACTED}${quote}`;
    },
  },
  {
    // The whole header value (scheme + credentials), whatever the scheme.
    name: "authorization-header",
    re: /\b((?:proxy-)?authorization)(["']?\s*[:=]\s*["']?)([^\r\n"']+)/gi,
    replace: (_m, key, sep) => `${key}${sep}${REDACTED}`,
  },
  {
    name: "bearer",
    re: /\b(bearer)(\s+)([A-Za-z0-9._~+/=-]{6,})/gi,
    replace: (_m, word, sp) => `${word}${sp}${REDACTED}`,
  },
  {
    name: "url-credentials",
    re: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]+):([^\s@/]+)@/gi,
    replace: (_m, scheme, user) => `${scheme}${user}:${REDACTED}@`,
  },
  {
    // key (ending in a secret word) = or : value; the key may be quoted (JSON),
    // and a quoted value is redacted up to its closing quote (spaces included).
    // An unquoted value may be a command substitution with spaces: a lookup,
    // kept whole (isHarmless), not cut at the first space.
    name: "key-value",
    re: /\b([A-Za-z0-9_.-]*(?:password|passwd|passphrase|token|secret|api[_-]?key))(["']?\s*[=:]\s*)("[^"\r\n]*"|'[^'\r\n]*'|\$\([^()]*\)(?=$|[\s;&|,])|[^\s"',;&}[\]]+)/gi,
    replace: (m, key, sep, value) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
      const inner = quote ? value.slice(1, -1) : value;
      return inner === "" || isHarmless(inner) ? m : `${key}${sep}${quote}${REDACTED}${quote}`;
    },
  },
  {
    // Space-separated CLI flags: --password secret, --token ghp_xxx, --api-key xxx
    name: "cli-flag",
    re: /(^|\s)(--(?:[a-z0-9-]+-)?(?:password|passwd|passphrase|token|secret|api-key))(\s+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"';&|-][^\s"';&|]*)/gi,
    replace: (m, pre, flag, sp, value) => {
      const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
      const inner = quote ? value.slice(1, -1) : value;
      return inner === "" || isHarmless(inner) ? m : `${pre}${flag}${sp}${quote}${REDACTED}${quote}`;
    },
  },
  {
    // curl-style -u / --user user:password (unquoted or quoted "user:password" / 'user:password')
    name: "cli-user-pass",
    re: /(^|\s)(-u|--user)(\s+)(["']?)([^\s:'"]+):((?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';&|]+))\4/g,
    replace: (_m, pre, flag, sp, quote, user) => `${pre}${flag}${sp}${quote}${user}:${REDACTED}${quote}`,
  },
  {
    // Well-known standalone API token prefixes (GitHub PAT, OpenAI/Anthropic sk-, Slack xox-)
    name: "token-prefix",
    re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => REDACTED,
  },
];

export type Redacted = { text: string; count: number };

/** Redact one line. `count` = how many spans were replaced. */
export function redactLine(line: string): Redacted {
  let count = 0;
  let text = line;
  for (const rule of RULES) {
    text = text.replace(rule.re, (...args: unknown[]) => {
      const groups = args.slice(0, -2).map(String) as string[];
      const out = rule.replace(...groups);
      if (out !== groups[0]) count++;
      return out;
    });
  }
  return { text, count };
}

export const REDACTION_RULES = RULES.map((r) => r.name);

/** An env name whose value is a secret by name alone. */
export const SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASS|PASSWORD|PASSWD|AUTH|CREDENTIAL|CREDENTIALS|COOKIE|WEBHOOK)$/i;

/** A crontab env line's value: fully redacted for secret names, else redactLine. */
export function redactEnv(name: string, value: string): string {
  if (SECRET_ENV_NAME.test(name) && value !== "" && !isHarmless(value.replace(/^(["'])(.*)\1$/, "$2"))) return REDACTED;
  return redactLine(value).text;
}

/** Shorthand: just the redacted text. */
export const redact = (s: string) => redactLine(s).text;
