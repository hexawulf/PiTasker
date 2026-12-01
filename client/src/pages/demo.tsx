import { useState } from "react";
import { Link } from "wouter";
import { ArrowLeft, CheckCircle2, Clock3, Network, ShieldCheck } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

type View = "tasks" | "runs" | "fleet";
const TASKS = [
  { name: "database-backup", runner: "crontab", schedule: "daily at 02:15", command: "/srv/demo/bin/database-backup", status: "success" },
  { name: "queue-health", runner: "crontab", schedule: "every 10 minutes", command: "/srv/demo/bin/queue-health", status: "success" },
  { name: "archive-sync", runner: "crontab", schedule: "weekdays at 06:30", command: "/srv/demo/bin/archive-sync", status: "warning" },
] as const;
const RUNS = [
  { task: "database-backup", time: "02:15 UTC", result: "Success", detail: "completed in 4.2 s · exit 0" },
  { task: "queue-health", time: "02:10 UTC", result: "Success", detail: "completed in 18 ms · exit 0" },
  { task: "archive-sync", time: "02:00 UTC", result: "Failed", detail: "example remote unavailable · exit 1" },
] as const;
const HOSTS = [
  { name: "demo-hub", version: "3.0.0", status: "online", jobs: 3 },
  { name: "agent-1", version: "3.0.0", status: "online", jobs: 8 },
  { name: "agent-2", version: "2.4.2", status: "update available", jobs: 5 },
  { name: "agent-3", version: "3.0.0", status: "online", jobs: 4 },
] as const;

const STATUS: Record<string, string> = {
  online: "border-pi-success text-pi-success",
  "update available": "border-pi-warning text-pi-warning",
  Success: "border-pi-success text-pi-success",
  Failed: "border-pi-error text-pi-error",
};

/** Fixture-only public preview. It deliberately has no auth, API, or agent client. */
export default function DemoPage() {
  const [view, setView] = useState<View>("tasks");
  return (
    <main className="min-h-screen bg-pi-dark text-pi-text">
      <header className="border-b border-pi-border bg-pi-darker">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link href="/" className="inline-flex items-center gap-2 text-sm text-pi-text hover:underline"><ArrowLeft className="h-4 w-4" aria-hidden />Public landing page</Link>
          <div className="flex items-center gap-3"><ThemeToggle /><Link href="/login" className="rounded-md bg-pi-accent px-3 py-2 text-sm font-semibold text-pi-on-accent hover:bg-pi-accent-hover">Sign in</Link></div>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <div className="mb-6 rounded-lg border border-pi-warning bg-pi-warning-soft p-4" role="status" data-testid="demo-banner">
          <p className="flex items-center gap-2 font-semibold"><ShieldCheck className="h-4 w-4" aria-hidden />Synthetic demo · read-only</p>
          <p className="mt-1 text-sm text-pi-text-muted">Crontab jobs, their run history and four example agents are fixed fixtures. This page makes no API requests and cannot connect to a host.</p>
        </div>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div><p className="text-xs font-semibold uppercase tracking-wide text-pi-accent-text">PiTasker v3 preview</p><h1 className="mt-1 text-2xl font-bold">Cron and task overview</h1></div>
          <p className="text-xs text-pi-text-muted">Example snapshot · 02:15 UTC</p>
        </div>
        <nav className="mb-5 flex gap-2 rounded-xl bg-pi-darker p-1" role="tablist" aria-label="Demo views">
          {(["tasks", "runs", "fleet"] as const).map((item) => <button key={item} type="button" role="tab" aria-selected={view === item} onClick={() => setView(item)} className={cn("rounded-lg px-4 py-2 text-sm font-medium capitalize", view === item ? "bg-pi-accent text-pi-on-accent" : "text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-text")} data-testid={`demo-tab-${item}`}>{item}</button>)}
        </nav>
        {view === "tasks" && <section aria-label="Synthetic scheduled tasks" className="grid gap-3 md:grid-cols-2">
          {TASKS.map((task) => <article key={task.name} className="min-w-0 rounded-xl border border-pi-border bg-pi-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{task.name}</h2><span className="rounded-full border border-pi-border px-2 py-0.5 text-xs">{task.runner}</span></div>
            <p className="mt-2 text-sm text-pi-text-muted">{task.schedule}</p><code className="mt-2 block break-all rounded bg-pi-darker px-2 py-1.5 font-mono text-xs">{task.command}</code>
            <p className="mt-3 flex items-center gap-2 text-xs text-pi-text-muted"><CheckCircle2 className={cn("h-4 w-4", task.status === "success" ? "text-pi-success" : "text-pi-warning")} aria-hidden />Last run {task.status === "success" ? "succeeded" : "needs attention"} · sample data</p>
          </article>)}
        </section>}
        {view === "runs" && <section className="overflow-hidden rounded-xl border border-pi-border bg-pi-card" aria-label="Synthetic run history" data-testid="demo-runs">
          <h2 className="border-b border-pi-border p-4 font-semibold">Recent runs</h2>
          <ul className="divide-y divide-pi-border">{RUNS.map((run) => <li key={`${run.task}-${run.time}`} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div><h3 className="font-medium">{run.task}</h3><p className="mt-1 flex items-center gap-1 text-xs text-pi-text-muted"><Clock3 className="h-3.5 w-3.5" aria-hidden />{run.time} · {run.detail}</p></div>
            <span className={cn("rounded-full border px-2 py-1 text-xs font-medium", STATUS[run.result])}>{run.result}</span>
          </li>)}</ul>
        </section>}
        {view === "fleet" && <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Synthetic fleet" data-testid="demo-fleet">
          {HOSTS.map((host) => <article key={host.name} className="rounded-xl border border-pi-border bg-pi-card p-4">
            <div className="flex items-center gap-2"><Network className="h-4 w-4 text-pi-accent-text" aria-hidden /><h2 className="font-semibold">{host.name}</h2></div>
            <p className="mt-3 text-sm text-pi-text-muted">PiTasker agent {host.version}</p><span className={cn("mt-3 inline-flex rounded-full border px-2 py-1 text-xs font-medium", STATUS[host.status])}>{host.status}</span>
            <p className="mt-3 text-xs text-pi-text-muted">{host.jobs} scheduled jobs · read-only</p>
          </article>)}
        </section>}
        <p className="mt-5 text-center text-xs text-pi-text-muted">Every value is synthetic. The demo does not read your session, crontab, logs, or fleet.</p>
      </div>
    </main>
  );
}
