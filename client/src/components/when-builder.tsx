// The When builder (4.0, docs/plans/4.0-crontab-builder.md): a schedule as a
// sentence, not as cron syntax. Each mode writes the cron string for the row
// (single source of truth); readWhen picks the simplest mode that rebuilds the
// string byte for byte, so nothing normalises behind the user's back.
// Advanced is the existing ScheduleBuilder (raw five fields + macros), with
// the DOM/DOW=OR trap called out inline.
import { useState, type ComponentProps } from "react";
import { AlertCircle, Check, Copy } from "lucide-react";
import { describeCron, nextRuns, parseCron } from "@shared/cron";
import { buildWhen, readWhen, quietMinute, type WhenMode, type WhenState } from "@shared/when";
import { ScheduleBuilder } from "@/components/schedule-builder";
import { Input } from "@/components/ui/input";
import { formatRunTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const MODES: { id: WhenMode; label: string }[] = [
  { id: "interval", label: "Interval" },
  { id: "hourly", label: "Hourly" },
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "yearly", label: "Yearly" },
  { id: "advanced", label: "Advanced" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const selectCls = "h-9 rounded-md border border-pi-border bg-pi-input px-2 text-sm text-pi-text";

const nOr = (v: string, fallback: number, min: number, max: number): number => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * A number field that can be CLEARED while typing (B2 review r7 #3): an empty
 * or half-typed field commits nothing until it parses, and blur restores the
 * last committed value. `pad` keeps the two-digit display ("07") the modes had.
 */
function NumberField({ value, onCommit, min, max, pad = false, ...rest }: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & { value: number; onCommit: (n: number) => void; min: number; max: number; pad?: boolean }) {
  const shown = (n: number) => (pad ? String(n).padStart(2, "0") : String(n));
  const [text, setText] = useState(shown(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    // adjust during render: a value change from outside replaces the text,
    // unless it is the echo of what was just typed and committed
    setSeen(value);
    if (shown(value) !== text) setText(shown(value));
  }
  return (
    <Input
      {...rest}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const t = e.target.value.trim();
        if (/^\d+$/.test(t)) onCommit(Math.min(max, Math.max(min, Number.parseInt(t, 10))));
      }}
      onBlur={() => setText(shown(value))}
    />
  );
}

/** Default state when the user switches a row into a mode it was not in. */
function modeDefault(mode: WhenMode, usedMinutes: number[]): WhenState {
  switch (mode) {
    case "interval":
      return { mode: "interval", unit: "minutes", every: 15, start: quietMinute(usedMinutes, 15) ?? 1, minute: 0 };
    case "hourly":
      return { mode: "hourly", minute: quietMinute(usedMinutes, 60) ?? 30 };
    case "daily":
      return { mode: "daily", times: [{ hour: 7, minute: 15 }] };
    case "weekly":
      return { mode: "weekly", days: [1], hour: 7, minute: 15 };
    case "monthly":
      return { mode: "monthly", days: [1], hour: 3, minute: 0 };
    case "yearly":
      return { mode: "yearly", month: 1, day: 1, hour: 0, minute: 0 };
    case "advanced":
      return { mode: "advanced" };
  }
}

/** The When builder: one row's schedule. `usedMinutes` powers the quiet-minute suggestion. */
export function WhenBuilder({
  value,
  onChange,
  timeZone,
  usedMinutes = [],
}: {
  value: string;
  onChange: (expr: string) => void;
  /** The node's time zone (next runs are shown in it). */
  timeZone: string;
  /** Minute offsets other rows on this node already fire on. */
  usedMinutes?: number[];
}) {
  const parsed = readWhen(value);
  const [mode, setMode] = useState<WhenMode>(parsed.mode);
  const [copied, setCopied] = useState(false);

  // The chip follows the string: a value edited elsewhere (revert, another
  // mode's field) shows the mode that actually rebuilds it.
  const active: WhenMode = mode === "advanced" ? "advanced" : parsed.mode;

  const switchMode = (m: WhenMode) => {
    if (m === active) return; // clicking the active chip never rewrites anything
    setMode(m);
    const built = buildWhen(modeDefault(m, usedMinutes));
    if (built) onChange(built);
  };

  const emit = (s: WhenState) => {
    const built = buildWhen(s);
    if (built) onChange(built);
  };

  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const ok = parseCron(value).ok;
  const runs = ok && value.trim() !== "@reboot" ? nextRuns(value, timeZone, 5) : [];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard needs a gesture; the string is visible next to the button */
    }
  };

  const p = parseCron(value);
  const domDowTrap = p.ok && p.fields && !p.fields[2].star && !p.fields[4].star;

  return (
    <div className="space-y-3" data-testid="when-builder">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Schedule mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => switchMode(m.id)}
            aria-pressed={active === m.id}
            className={cn(
              "rounded-full border px-2.5 py-1 text-xs transition-colors",
              active === m.id ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border text-pi-text hover:bg-pi-card-hover",
            )}
            data-mode={m.id}
          >
            {m.label}
          </button>
        ))}
      </div>

      {mode === "advanced" || active === "advanced" ? (
        <div className="space-y-2">
          <ScheduleBuilder value={value} onChange={onChange} timeZone={timeZone} allowReboot />
          {domDowTrap && (
            <p className="flex items-start gap-2 rounded-md border border-pi-warning p-2 text-xs text-pi-warning" data-testid="dom-dow-trap">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              Day of month AND weekday together means OR in cron, not AND: the job fires on both. This builder never makes that combination.
            </p>
          )}
        </div>
      ) : active === "interval" && parsed.mode === "interval" ? (
        <div className="space-y-2">
          {parsed.unit === "minutes" ? (
            <p className="flex flex-wrap items-center gap-1.5 text-sm">
              Every
              <NumberField aria-label="Every N minutes" className="h-8 w-16 px-2 font-mono" value={parsed.every} onCommit={(n) => emit({ ...parsed, every: n })} min={1} max={59} />
              minutes, starting at minute
              <NumberField aria-label="Starting at minute" className="h-8 w-16 px-2 font-mono" value={parsed.start} onCommit={(n) => emit({ ...parsed, start: n })} min={0} max={59} />
            </p>
          ) : (
            <p className="flex flex-wrap items-center gap-1.5 text-sm">
              Every
              <NumberField aria-label="Every N hours" className="h-8 w-16 px-2 font-mono" value={parsed.every} onCommit={(n) => emit({ ...parsed, every: n })} min={1} max={12} />
              hours, at minute
              <NumberField aria-label="At minute" className="h-8 w-16 px-2 font-mono" value={parsed.minute} onCommit={(n) => emit({ ...parsed, minute: n })} min={0} max={59} />
            </p>
          )}
          {/* usedMinutes are minute offsets: for the hour interval the relevant
              period is the hour (60), not the hour step */}
          <QuietMinute used={usedMinutes} every={parsed.unit === "minutes" ? parsed.every : 60} onPick={(m) => emit(parsed.unit === "minutes" ? { ...parsed, start: m } : { ...parsed, minute: m })} />
        </div>
      ) : active === "hourly" && parsed.mode === "hourly" ? (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            Every hour at minute
            <NumberField aria-label="At minute" className="h-8 w-16 px-2 font-mono" value={parsed.minute} onCommit={(n) => emit({ ...parsed, minute: n })} min={0} max={59} />
          </p>
          <QuietMinute used={usedMinutes} every={60} onPick={(m) => emit({ ...parsed, minute: m })} />
        </div>
      ) : active === "daily" && parsed.mode === "daily" ? (
        <div className="space-y-2">
          {parsed.times.map((t, i) => (
            <p key={i} className="flex flex-wrap items-center gap-1.5 text-sm">
              Every day at
              <NumberField
                aria-label="Hour"
                className="h-8 w-16 px-2 font-mono"
                value={t.hour}
                onCommit={(n) => {
                  const times = parsed.times.map((x, j) => (j === i ? { ...x, hour: n } : x));
                  emit({ ...parsed, times });
                }}
                min={0}
                max={23}
                pad
              />
              :
              <NumberField
                aria-label="Minute"
                className="h-8 w-16 px-2 font-mono"
                value={t.minute}
                onCommit={(minute) => {
                  // one line only when the minutes match: the rest keep their old value
                  emit({ ...parsed, times: parsed.times.map((x) => ({ hour: x.hour, minute })) });
                }}
                min={0}
                max={59}
                pad
              />
              {parsed.times.length > 1 && (
                <button type="button" className="text-xs text-pi-text-muted underline-offset-2 hover:underline" onClick={() => emit({ ...parsed, times: parsed.times.filter((_, j) => j !== i) })}>
                  remove
                </button>
              )}
            </p>
          ))}
          <button
            type="button"
            className="rounded-full border border-pi-border px-2.5 py-1 text-xs hover:bg-pi-card-hover"
            onClick={() => emit({ ...parsed, times: [...parsed.times, { hour: 19, minute: parsed.times[0].minute }] })}
          >
            + add time
          </button>
          <p className="text-xs text-pi-text-muted">Several times share one line only when the minutes match; anything else is Advanced.</p>
        </div>
      ) : active === "weekly" && parsed.mode === "weekly" ? (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            On
            {DAYS.map((d, i) => {
              const day = i === 6 ? 0 : i + 1; // cron writes Sunday as 0 (7 is accepted too)
              const on = parsed.days.includes(day) || (day === 0 && parsed.days.includes(7));
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  className={cn("rounded-full border px-2 py-1 text-xs", on ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")}
                  onClick={() =>
                    emit({
                      ...parsed,
                      days: on
                        ? parsed.days.filter((x) => x !== day && !(day === 0 && x === 7))
                        : [...parsed.days, day],
                    })
                  }
                >
                  {d}
                </button>
              );
            })}
          </p>
          <p className="flex flex-wrap items-center gap-1.5">
            <button type="button" className="rounded-full border border-pi-border px-2.5 py-1 text-xs hover:bg-pi-card-hover" onClick={() => emit({ ...parsed, days: [1, 2, 3, 4, 5] })}>
              weekdays
            </button>
            <button type="button" className="rounded-full border border-pi-border px-2.5 py-1 text-xs hover:bg-pi-card-hover" onClick={() => emit({ ...parsed, days: [0, 6] })}>
              weekends
            </button>
          </p>
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            at
            <NumberField aria-label="Hour" className="h-8 w-16 px-2 font-mono" value={parsed.hour} onCommit={(n) => emit({ ...parsed, hour: n })} min={0} max={23} pad />
            :
            <NumberField aria-label="Minute" className="h-8 w-16 px-2 font-mono" value={parsed.minute} onCommit={(n) => emit({ ...parsed, minute: n })} min={0} max={59} pad />
          </p>
        </div>
      ) : active === "monthly" && parsed.mode === "monthly" ? (
        <div className="space-y-2">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            On day
            {parsed.days.map((d, i) => (
              <NumberField
                key={i}
                aria-label={`Day ${i + 1}`}
                className="h-8 w-16 px-2 font-mono"
                value={d}
                onCommit={(n) => {
                  const days = [...parsed.days];
                  days[i] = n;
                  emit({ ...parsed, days });
                }}
                min={1}
                max={28}
              />
            ))}
            <button type="button" className="rounded-full border border-pi-border px-2.5 py-1 text-xs hover:bg-pi-card-hover" onClick={() => emit({ ...parsed, days: [...parsed.days, 15] })}>
              + add day
            </button>
            {parsed.days.length > 1 && (
              <button type="button" className="text-xs text-pi-text-muted underline-offset-2 hover:underline" onClick={() => emit({ ...parsed, days: parsed.days.slice(0, -1) })}>
                remove last
              </button>
            )}
          </p>
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            of every month at
            <NumberField aria-label="Hour" className="h-8 w-16 px-2 font-mono" value={parsed.hour} onCommit={(n) => emit({ ...parsed, hour: n })} min={0} max={23} pad />
            :
            <NumberField aria-label="Minute" className="h-8 w-16 px-2 font-mono" value={parsed.minute} onCommit={(n) => emit({ ...parsed, minute: n })} min={0} max={59} pad />
          </p>
          <p className="text-xs text-pi-text-muted">Cron has no "last day of the month": use day 28 or a guard in the script.</p>
        </div>
      ) : active === "yearly" && parsed.mode === "yearly" ? (
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          Every
          <select aria-label="Month" className={selectCls} value={parsed.month} onChange={(e) => emit({ ...parsed, month: nOr(e.target.value, parsed.month, 1, 12) })}>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
          <NumberField aria-label="Day" className="h-8 w-16 px-2 font-mono" value={parsed.day} onCommit={(n) => emit({ ...parsed, day: n })} min={1} max={31} />
          at
          <NumberField aria-label="Hour" className="h-8 w-16 px-2 font-mono" value={parsed.hour} onCommit={(n) => emit({ ...parsed, hour: n })} min={0} max={23} pad />
          :
          <NumberField aria-label="Minute" className="h-8 w-16 px-2 font-mono" value={parsed.minute} onCommit={(n) => emit({ ...parsed, minute: n })} min={0} max={59} pad />
        </p>
      ) : (
        <p className="text-sm text-pi-text-muted">Pick a mode above; the cron string stays in Advanced.</p>
      )}

      {/* Always shown: the string, plain words, and the next runs in the node's zone. */}
      <div className="rounded-md border border-pi-border bg-pi-darker p-2 text-xs" data-testid="when-preview">
        <p className="flex items-center gap-2">
          <code className="font-mono text-pi-text">{value || "—"}</code>
          <button type="button" onClick={copy} className="rounded p-1 text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-text" aria-label="Copy the cron string" data-testid="copy-cron">
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          </button>
        </p>
        {ok && (
          <>
            <p className="mt-1 text-pi-text-muted">{describeCron(value)}</p>
            {runs.length > 0 && (
              <p className="mt-1 text-pi-text-muted">
                Next: {runs.map((r) => formatRunTime(r, timeZone)).join(" · ")} <span className="text-pi-text-muted">({timeZone})</span>
                {browserTz !== timeZone && runs[0] && <span className="text-pi-text-muted"> · your browser: {formatRunTime(runs[0], browserTz)} ({browserTz})</span>}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function QuietMinute({ used, every, onPick }: { used: number[]; every: number; onPick: (m: number) => void }) {
  const q = quietMinute(used, every);
  if (q === null) return null;
  return (
    <button type="button" className="rounded-full border border-pi-border px-2.5 py-1 text-xs hover:bg-pi-card-hover" onClick={() => onPick(q)} data-testid="quiet-minute">
      Pick a quiet minute: {q}
    </button>
  );
}
