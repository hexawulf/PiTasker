// The command composer (4.0, docs/plans/4.0-crontab-builder.md): a job's
// command as a base command plus the house wrappers — the script picker (the
// node's known scripts with their bin.git status), arguments, and toggles
// for the log redirect, flock, the kuma push, nice/ionice and timeout.
// The line text stays the source of truth: readToggles splits it, applyToggles
// writes it back, so nothing is rebuilt from anything else.
import { useId, useMemo, useState } from "react";
import { AlertTriangle, Check, FileWarning } from "lucide-react";
import type { ScriptInfo } from "@shared/fleet";
import { applyToggles, defaultLogFile, readToggles, type CommandToggles } from "@/lib/builder";
import { Input } from "@/components/ui/input";
import { TypingInput } from "@/components/typing-input";
import { cn } from "@/lib/utils";

const selectCls = "h-9 w-full min-w-0 rounded-md border border-pi-border bg-pi-input px-2 text-sm text-pi-text";
const chip = "rounded-full border px-2.5 py-1 text-xs transition-colors";

/** The node's scripts, from the snapshot's entries (deduplicated, sorted). */
export function scriptOptions(entries: { command: string; script?: ScriptInfo }[]): ScriptInfo[] {
  const byPath = new Map<string, ScriptInfo>();
  for (const e of entries) if (e.script?.path) byPath.set(e.script.path, e.script);
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function ScriptStatus({ script }: { script: ScriptInfo }) {
  if (!script.exists) return <span className="text-pi-error" title="missing on this node"><AlertTriangle className="h-3.5 w-3.5" aria-hidden /></span>;
  if (script.dirty) return <span className="text-pi-warning" title="uncommitted changes in bin.git"><FileWarning className="h-3.5 w-3.5" aria-hidden /></span>;
  if (script.tracked) return <span className="text-pi-success" title="committed to bin.git"><Check className="h-3.5 w-3.5" aria-hidden /></span>;
  return null;
}

/** One job's command. `onChange` receives the new full command text. */
export function CommandComposer({
  command,
  onChange,
  name,
  scripts,
  disabled,
}: {
  command: string;
  onChange: (command: string) => void;
  /** The job's name (the default log file derives from it). */
  name: string;
  /** The node's known scripts (picker); empty = free text only. */
  scripts: ScriptInfo[];
  disabled?: boolean;
}) {
  const { toggles, base } = useMemo(() => readToggles(command), [command]);
  const [freeText, setFreeText] = useState(false);
  const picked = scripts.find((s) => s.path === base || base.startsWith(`${s.path} `)) ?? null;
  const pickerId = useId();
  const set = (patch: Partial<CommandToggles>) => onChange(applyToggles(base, { ...toggles, ...patch }));

  const setBase = (newBase: string) => onChange(applyToggles(newBase.trim(), toggles));

  return (
    <div className="space-y-2" data-testid="command-composer">
      {(freeText || scripts.length === 0) && (
        <div>
          {scripts.length > 0 && (
            <button type="button" className="mb-1 block text-xs text-pi-accent-text underline-offset-2 hover:underline" onClick={() => setFreeText(false)}>
              back to the script picker
            </button>
          )}
          <label className="mb-1 block text-xs text-pi-text-muted">Command</label>
          <TypingInput aria-label="Command" className="font-mono text-sm" value={base} onValueChange={(v) => setBase(v)} placeholder="/home/user/bin/script --arg" spellCheck={false} autoComplete="off" disabled={disabled} />
        </div>
      )}

      {!freeText && scripts.length > 0 && (
        <>
          <div>
            <label htmlFor={pickerId} className="mb-1 block text-xs text-pi-text-muted">Script</label>
            <select
              id={pickerId}
              className={selectCls}
              value={picked?.path ?? ""}
              onChange={(e) => {
                if (e.target.value === "__free__") setFreeText(true);
                else setBase(e.target.value);
              }}
              disabled={disabled}
              data-testid="script-picker"
            >
              <option value="">— pick a script —</option>
              {scripts.map((s) => (
                <option key={s.path} value={s.path}>
                  {s.path}
                  {!s.exists ? " (missing)" : s.dirty ? " (bin.git: uncommitted)" : ""}
                </option>
              ))}
              <option value="__free__">something else…</option>
            </select>
            {picked && (
              <p className="mt-1 flex items-center gap-1.5 text-xs text-pi-text-muted">
                <ScriptStatus script={picked} />
                {picked.exists ? (picked.dirty ? "uncommitted changes in bin.git" : picked.tracked ? "committed to bin.git" : "not tracked in bin.git") : "missing on this node"}
              </p>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs text-pi-text-muted">Arguments</label>
            <TypingInput
              aria-label="Arguments"
              className="font-mono text-sm"
              value={picked ? base.slice(picked.path.length).replace(/^\s+/, "") : base}
              onValueChange={(v) => setBase(picked ? `${picked.path} ${v}`.trimEnd() : v)}
              placeholder="--quiet --date today"
              spellCheck={false}
              autoComplete="off"
              disabled={disabled}
            />
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Command options">
        <button
          type="button"
          aria-pressed={toggles.logFile !== null}
          className={cn(chip, toggles.logFile !== null ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")}
          onClick={() => set({ logFile: toggles.logFile === null ? defaultLogFile(name) : null })}
          title="Append the output to a log file (>> ~/logs/<name>.log 2>&1)"
          data-testid="toggle-log"
        >
          log {toggles.logFile !== null ? "on" : "off"}
        </button>
        {toggles.logFile !== null && (
          <TypingInput
            aria-label="Log file"
            className="h-8 w-52 px-2 font-mono text-xs"
            value={toggles.logFile}
            onValueChange={(v) => set({ logFile: v.trim() || null })}
            spellCheck={false}
            autoComplete="off"
          />
        )}
        <button
          type="button"
          aria-pressed={toggles.flock !== null}
          className={cn(chip, toggles.flock !== null ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")}
          onClick={() => set({ flock: toggles.flock === null ? `${(name || "job").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}.lock` : null })}
          title="Hold a lock file so overlapping runs skip (flock -n)"
        >
          flock {toggles.flock !== null ? "on" : "off"}
        </button>
        {toggles.flock !== null && (
          <Input aria-label="Flock lock file" className="h-8 w-40 px-2 font-mono text-xs" value={toggles.flock} onChange={(e) => set({ flock: e.target.value.trim() || null })} spellCheck={false} autoComplete="off" />
        )}
        <button
          type="button"
          aria-pressed={toggles.kumaSlug !== null}
          className={cn(chip, toggles.kumaSlug !== null ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")}
          onClick={() => set({ kumaSlug: toggles.kumaSlug === null ? (name || "job").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") : null })}
          title="Report the run to Uptime Kuma (kuma-push-run.sh <slug> --)"
        >
          kuma {toggles.kumaSlug !== null ? "on" : "off"}
        </button>
        {toggles.kumaSlug !== null && (
          <Input aria-label="Kuma slug" className="h-8 w-40 px-2 font-mono text-xs" value={toggles.kumaSlug} onChange={(e) => set({ kumaSlug: e.target.value.trim() || null })} spellCheck={false} autoComplete="off" />
        )}
        <button type="button" aria-pressed={toggles.nice} className={cn(chip, toggles.nice ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")} onClick={() => set({ nice: !toggles.nice })} title="Run at a lower CPU priority (nice -n 10)">
          nice
        </button>
        <button type="button" aria-pressed={toggles.ionice} className={cn(chip, toggles.ionice ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")} onClick={() => set({ ionice: !toggles.ionice })} title="Run at a lower I/O priority (ionice -c2)">
          ionice
        </button>
        <button type="button" aria-pressed={toggles.timeoutSec !== null} className={cn(chip, toggles.timeoutSec !== null ? "border-pi-accent bg-pi-accent text-pi-on-accent" : "border-pi-border hover:bg-pi-card-hover")} onClick={() => set({ timeoutSec: toggles.timeoutSec === null ? 300 : null })} title="Kill the job after N seconds (timeout N)">
          timeout {toggles.timeoutSec !== null ? "on" : "off"}
        </button>
        {toggles.timeoutSec !== null && (
          <Input
            aria-label="Timeout seconds"
            className="h-8 w-20 px-2 font-mono text-xs"
            value={String(toggles.timeoutSec)}
            onChange={(e) => {
              const n = Number.parseInt(e.target.value, 10);
              set({ timeoutSec: Number.isFinite(n) && n > 0 ? n : 60 });
            }}
            inputMode="numeric"
            spellCheck={false}
            autoComplete="off"
          />
        )}
      </div>
      <p className="truncate font-mono text-xs text-pi-text-muted" title={command}>
        {command || "—"}
      </p>
    </div>
  );
}
