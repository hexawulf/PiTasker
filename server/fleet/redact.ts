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

// Values we never treat as secrets (flags and placeholders).
const HARMLESS = /^(true|false|null|none|nil|undefined|yes|no|on|off|\*+|x+|\[redacted\]|<redacted>|redacted|\$\{?[a-z_][a-z0-9_]*\}?|%s)$/i;

// 4.0 (B0 review r1-r3): a value is a run of tokens (quoted strings, command
// substitutions, plain characters), so a substitution with spaces
// (`$(gpg --passphrase=x -d f)`), a literal glued to it (`$(true)abc123`) or a
// quote inside it (`"$(gpg --passphrase="x")"`) is ONE value, redacted whole.
// No substitution is ever trusted as a harmless "lookup": the allowlist tried
// in r1-r2 kept leaking. Balanced `$(...)` up to 3 levels deep; deeper or
// unterminated `$(...` and backticks run to the end of the line (fail closed).
const BT = "`";
const SUBST = String.raw`\$\((?:[^()\r\n]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))*\)|\$\([^\r\n]*|` + `${BT}[^${BT}\r\n]*${BT}?`;
// An unclosed quote runs to the end of the line, like an unclosed `$(` (fail closed: `# DB_PASSWORD="hunter2`).
// An escaped quote is part of the quoted token, so a value like "ab\"cd efgh" runs to
// its real closing quote and never leaks the tail after the escaped quote.
const QUOTED = String.raw`"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|"[^\r\n]*|'[^\r\n]*`;
/** A value regex source: tokens of SUBST | QUOTED | a plain char outside `stop` | a `$` that is not `$(`. */
const value = (stop: string, notFirst = "") => `${notFirst}(?:${SUBST}|${QUOTED}|[^\\s"'${BT}$${stop}]|\\$(?!\\())+`;

/** The replacement for a matched value, or null when it is empty or a placeholder. */
function redactValue(v: string): string | null {
  const q = v[0];
  const quoted = v.length >= 2 && (q === '"' || q === "'") && v.endsWith(q) && !v.slice(1, -1).includes(q);
  const inner = quoted ? v.slice(1, -1) : v;
  if (inner === "" || HARMLESS.test(inner)) return null;
  return quoted ? `${q}${REDACTED}${q}` : REDACTED;
}

const SECRET_WORDS = "KEY|TOKEN|SECRET|PASS|PASSWORD|PASSWD|AUTH|CREDENTIAL|CREDENTIALS|COOKIE|WEBHOOK";

const RULES: Rule[] = [
  {
    // Upper-case env assignments whose name ends in a secret word (crontab
    // commands often start with them), bare names (`KEY=...`, `AUTH=...`) too.
    // Before key-value, which would leave *_AUTH / *_KEY (without API_) alone.
    name: "env-assignment",
    re: new RegExp(String.raw`\b((?:[A-Z][A-Z0-9_]*)?(?:${SECRET_WORDS}))(=)(${value(";&|")})`, "g"),
    replace: (m, key, sep, v) => {
      const r = redactValue(v);
      return r === null ? m : `${key}${sep}${r}`;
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
    name: "key-value",
    re: new RegExp(String.raw`\b([A-Za-z0-9_.-]*(?:password|passwd|passphrase|token|secret|api[_-]?key))(["']?\s*[=:]\s*)(${value(",;&}[\\]")})`, "gi"),
    replace: (m, key, sep, v) => {
      const r = redactValue(v);
      return r === null ? m : `${key}${sep}${r}`;
    },
  },
  {
    // Space-separated CLI flags: --password secret, --token ghp_xxx, --api-key xxx
    name: "cli-flag",
    re: new RegExp(String.raw`(^|\s)(--(?:[a-z0-9-]+-)?(?:password|passwd|passphrase|token|secret|api-key))(\s+)(${value(";&|", "(?!-)")})`, "gi"),
    replace: (m, pre, flag, sp, v) => {
      const r = redactValue(v);
      return r === null ? m : `${pre}${flag}${sp}${r}`;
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

/** An env name whose value is a secret by name alone. */
export const SECRET_ENV_NAME = new RegExp(`(${SECRET_WORDS})$`, "i");

/**
 * A crontab env line's value: fully redacted for secret names, else
 * redactCronLine (4.0: `NOTIFY_ARGS=hook_auth=s3cret` gets the same name rule
 * as every other crontab line, in envLines and lines[] alike).
 */
export function redactEnv(name: string, value: string): string {
  if (SECRET_ENV_NAME.test(name) && value !== "" && !HARMLESS.test(value.replace(/^(["'])(.*)\1$/, "$2"))) return REDACTED;
  return redactCronLine(value);
}

/** Shorthand: just the redacted text. */
export const redact = (s: string) => redactLine(s).text;

/**
 * 4.0: crontab lines (lines[], and entries[].line/command) get one more rule on
 * top of redactLine. Comments leave the node for the first time, and operators
 * comment out secrets while rotating them (`#db_pass=hunter2`,
 * `# HOOK_AUTH: s3cret`, `#restic_key=abc`), which the generic rules miss: they
 * want an upper-case name or a password|token|secret|api_key key. So any
 * `name = value` or `name: value` whose name ends in a secret word
 * (SECRET_WORDS, any case, spaces allowed) loses its value — the same name rule
 * redactEnv applies to live env lines. The name may be followed by a quote before
 * the separator, so a JSON-style `{"hook_auth":"s3cret"}` in a job or comment line
 * is caught too (like the key-value rule). Active and commented-out jobs get the
 * same rule, so enabling a job in the Builder never reveals what the disabled
 * row hid. Fails closed: `$(…)` values are redacted too; only the placeholders
 * in HARMLESS stay. Over-redacting only locks that row in the Builder.
 */
const CRON_SECRET_RE = new RegExp(
  String.raw`(^|[^A-Za-z0-9_.])((?:[A-Za-z_][A-Za-z0-9_.-]*)?(?:${SECRET_WORDS}|PASSPHRASE))` +
    // a quoted key (JSON style) gets the key-value rule's stop set, so the value
    // ends at its closing quote and JSON punctuation stays visible
    String.raw`(?:(["']\s*[=:]\s*)(${value(",;&}[\\]")})|(\s*[=:]\s*)(${value("")}))`,
  "gi",
);

export function redactCronLine(line: string): string {
  return redact(line).replace(CRON_SECRET_RE, (m, pre: string, key: string, qSep: string, qVal: string, sep: string, v: string) => {
    const r = redactValue(qVal ?? v);
    return r === null ? m : `${pre}${key}${qSep ?? sep}${r}`;
  });
}
