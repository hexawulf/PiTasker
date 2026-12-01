// The Tasks tab — placeholder (4.0, B1). The 3.x task list, its editor and its
// runner are gone (Invariant R: PiTasker no longer schedules or runs anything),
// and the Crontab Builder that replaces this page lands in B2. Until then the
// page links to the read-only Fleet view, which shows every node's crontab.
import { Link } from "wouter";
import { ArrowRight, Hammer } from "lucide-react";

export default function TasksPage() {
  return (
    <section className="mx-auto max-w-xl rounded-xl border border-dashed border-pi-border bg-pi-card p-8 text-center" data-testid="tasks-placeholder">
      <Hammer className="mx-auto h-8 w-8 text-pi-text-muted" aria-hidden />
      <h2 className="mt-3 text-lg font-semibold">The Crontab Builder is coming</h2>
      <p className="mt-2 text-sm text-pi-text-muted">
        PiTasker 4.0 turns this page into a builder that reads your crontab and helps you write a new one — you install the result
        yourself. PiTasker no longer edits crontabs or runs jobs. Until the Builder lands, every crontab is on the Fleet tab,
        read-only.
      </p>
      <Link href="/fleet" className="mt-4 inline-flex items-center gap-1.5 text-sm text-pi-accent-text underline-offset-2 hover:underline">
        Go to Fleet <ArrowRight className="h-4 w-4" aria-hidden />
      </Link>
    </section>
  );
}
