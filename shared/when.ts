// The When builder (4.0, docs/plans/4.0-crontab-builder.md): schedules without
// cron syntax. A "sentence" per mode writes the cron string; readWhen picks
// the SIMPLEST mode that rebuilds EXACTLY the same string — anything else is
// Advanced (the raw five fields), so a schedule never normalises behind the
// user's back ("00 07" and "1,2,3,4,5" stay as written, in Advanced).
//
// Modes (the plan's table):
//   interval  "every 15 min, starting at minute 7"  → 7-59/15 * * * *  (start 0 → */15)
//             "every 2 h at :42, from hour 1"       → 42 1-23/2 * * *  (start 0 → */2)
//   hourly    "every hour at :30"                   → 30 * * * *
//   daily     "every day at 07:15 [+ add time]"     → 15 7,19 * * *    (minutes must match)
//   weekly    "on Mon–Fri at 07:15"                 → 15 7 * * 1-5     (runs of ≥3 compress)
//   monthly   "on day 1 [+ day] at 03:00"           → 0 3 1,15 * * *
//   yearly    "every Jan 1 at 00:00"               → 0 0 1 1 *
//   advanced  the raw five fields (+ macros, @reboot)
// Pure: shared by the Builder UI and the unit/e2e tests.
import { MACROS, parseCron, type ParsedField } from "./cron";

export type WhenMode = "interval" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "advanced";

export type WhenState =
  | { mode: "interval"; unit: "minutes" | "hours"; every: number; start: number; minute: number }
  | { mode: "hourly"; minute: number }
  | { mode: "daily"; times: { hour: number; minute: number }[] }
  | { mode: "weekly"; days: number[]; hour: number; minute: number }
  | { mode: "monthly"; days: number[]; hour: number; minute: number }
  | { mode: "yearly"; month: number; day: number; hour: number; minute: number }
  | { mode: "advanced" };

export type When =
  | ({ expr: string } & WhenState)
  | { mode: "advanced"; expr: string; invalid?: string };

const uniqSorted = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);

/** Runs of ≥3 consecutive values become ranges (1,2,3,4,5 → 1-5); pairs stay lists. */
function fieldList(values: number[]): string {
  const v = uniqSorted(values);
  const out: string[] = [];
  let i = 0;
  while (i < v.length) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    if (j - i >= 2) out.push(`${v[i]}-${v[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(v[k]));
    i = j + 1;
  }
  return out.join(",");
}

/** A plain list of numbers (no stars, no steps; ranges allowed — the byte-exact
 *  build check catches anything that would normalise, e.g. "1,2,3,4,5"). */
function plainList(f: ParsedField): number[] | null {
  if (f.star || f.source.includes("/") || f.source.includes("*")) return null;
  const values = uniqSorted([...f.values]);
  return values.length >= 1 ? values : null;
}

function single(f: ParsedField): number | null {
  if (f.star || f.source.includes(",") || f.source.includes("-") || f.source.includes("/")) return null;
  return f.values.size === 1 ? [...f.values][0] : null;
}

/** The only fields allowed to be non-star for a mode; the rest must be `*`. */
const isStar = (f: ParsedField) => f.star;

/** Split into the five fields, or null (macros/@reboot are Advanced). */
function five(expr: string): ParsedField[] | null {
  const p = parseCron(expr);
  if (!p.ok || p.macro || !p.fields) return null;
  return p.fields;
}

// interval-minutes: "3-59/15" or the every-N form ("*-slash-15").
function stepField(f: ParsedField, max: number): { start: number; every: number } | null {
  const m = new RegExp(`^(\\*|(\\d+)-${max})\\/(\\d+)$`).exec(f.source);
  if (!m) return null;
  return { start: m[2] === undefined ? 0 : Number(m[2]), every: Number(m[3]) };
}

// Writes the interval step back exactly as it is read: start 0 writes the every-N form.
function stepSource(start: number, every: number, max: number): string {
  return start === 0 ? `*/${every}` : `${start}-${max}/${every}`;
}

/** buildWhen: the cron string a state writes. */
export function buildWhen(s: WhenState): string | null {
  switch (s.mode) {
    case "interval":
      return s.unit === "minutes"
        ? `${stepSource(s.start, s.every, 59)} * * * *`
        : `${s.minute} ${stepSource(s.start, s.every, 23)} * * *`;
    case "hourly":
      return `${s.minute} * * * *`;
    case "daily": {
      if (s.times.length === 0) return null;
      const minutes = uniqSorted(s.times.map((t) => t.minute));
      if (minutes.length !== 1) return null; // one line per time only with matching minutes
      const hours = uniqSorted(s.times.map((t) => t.hour));
      return `${minutes[0]} ${hours.join(",")} * * *`;
    }
    case "weekly":
      return s.days.length ? `${s.minute} ${s.hour} * * ${fieldList(s.days)}` : null;
    case "monthly":
      return s.days.length ? `${s.minute} ${s.hour} ${uniqSorted(s.days).join(",")} * *` : null; // sorted + deduped, so it reads back as Monthly (r3 minor 4)
    case "yearly":
      return `${s.minute} ${s.hour} ${s.day} ${s.month} *`;
    case "advanced":
      return null; // the ScheduleBuilder owns the raw string
  }
}

/**
 * readWhen: the simplest mode that rebuilds `expr` byte for byte, else
 * Advanced (with the parse error, if any). This is the round trip the plan
 * requires: a mode is only chosen when buildWhen(state) === expr.
 */
export function readWhen(expr: string): When {
  const p = parseCron(expr);
  if (!p.ok) return { mode: "advanced", expr, invalid: p.error };
  if (p.reboot || p.macro) return { mode: "advanced", expr };
  const f = five(expr);
  if (!f) return { mode: "advanced", expr };
  const [mi, hr, dom, mon, dow] = f;
  const restStar = [hr, dom, mon, dow].every(isStar);
  const dayStar = [dom, mon, dow].every(isStar);

  // hourly: m * * * *  — every mode must rebuild the string byte for byte,
  // so "00 * * * *" and "0-59/15 * * * *" (start 0 writes */15) open in Advanced.
  if (restStar) {
    const m = single(mi);
    if (m !== null) {
      const s = { mode: "hourly", minute: m } as const;
      const e2 = buildWhen(s);
      if (e2 === expr) return { ...s, expr: e2 };
    }
    const step = stepField(mi, 59);
    if (step) {
      const s = { mode: "interval", unit: "minutes", every: step.every, start: step.start, minute: 0 } as const;
      const e2 = buildWhen(s);
      if (e2 === expr) return { ...s, expr: e2 };
    }
  }
  // interval hours: m h-step * * *  (m single)
  if (dayStar && isStar(dom) && isStar(mon) && isStar(dow)) {
    const m = single(mi);
    const step = stepField(hr, 23);
    if (m !== null && step) {
      const s = { mode: "interval", unit: "hours", every: step.every, start: step.start, minute: m } as const;
      const e2 = buildWhen(s);
      if (e2 === expr) return { ...s, expr: e2 };
    }
  }
  // daily: m h,h2 * * *
  if (dayStar) {
    const m = single(mi);
    const hours = plainList(hr);
    if (m !== null && hours) {
      const s = { mode: "daily", times: hours.map((h) => ({ hour: h, minute: m })) } as const;
      const expr2 = buildWhen(s);
      if (expr2 === expr) return { ...s, expr: expr2 };
    }
  }
  // weekly: m h * * dow
  if (isStar(dom) && isStar(mon) && !isStar(dow)) {
    const m = single(mi);
    const h = single(hr);
    const days = plainList(dow);
    if (m !== null && h !== null && days) {
      const s = { mode: "weekly", days, hour: h, minute: m } as const;
      const expr2 = buildWhen(s);
      if (expr2 === expr) return { ...s, expr: expr2 };
    }
  }
  // monthly: m h d,d2 * *
  if (isStar(mon) && isStar(dow)) {
    const m = single(mi);
    const h = single(hr);
    const days = plainList(dom);
    if (m !== null && h !== null && days) {
      const s = { mode: "monthly", days, hour: h, minute: m } as const;
      const expr2 = buildWhen(s);
      if (expr2 === expr) return { ...s, expr: expr2 };
    }
  }
  // yearly: m h d mon *
  if (isStar(dow)) {
    const m = single(mi);
    const h = single(hr);
    const d = single(dom);
    const mo = single(mon);
    if (m !== null && h !== null && d !== null && mo !== null) {
      const s = { mode: "yearly", month: mo, day: d, hour: h, minute: m } as const;
      const expr2 = buildWhen(s);
      if (expr2 === expr) return { ...s, expr: expr2 };
    }
  }
  return { mode: "advanced", expr };
}

/**
 * A quiet-minute suggestion for Interval/Hourly: an offset no other job on the
 * node uses (how the fleet staggers jobs today: 1-56/5, 2-57/5, 7-59/15).
 * `used` = the minute offsets other rows already fire on.
 */
export function quietMinute(used: number[], every: number, max = 59): number | null {
  // quiet = no existing job ever fires in the same minute: the interval starting
  // at m hits u only when u ≡ m (mod every).
  for (let m = 1; m <= max; m++) {
    if (!used.some((u) => ((u - m) % every + every) % every === 0)) return m;
  }
  return null;
}

/** The macro list the Advanced mode offers (@reboot included; see MACROS). */
export const WHEN_MACROS = Object.keys(MACROS);
