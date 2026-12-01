// The Builder's "Jobs" view (4.0.2): the same rows as "All lines", grouped
// for reading — a collapsed file header, "# ── X ──" sections with job counts,
// job cards with their description comments as a subtitle, dividers as a
// rule and blank lines as a gap. Presentation only: every row is still edited
// through the page's own row editors (render props), so the file, the diff
// and the byte-exact round trip are exactly those of "All lines".
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { BuilderRow } from "@/lib/builder";
import type { Structure } from "@/lib/structure";
import { cn } from "@/lib/utils";

export const disclosureCls =
  "flex min-w-0 items-center gap-1.5 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pi-accent";

export function StructuredRows({
  rows,
  structure,
  renderJob,
  renderLine,
  renderQuiet,
}: {
  rows: BuilderRow[];
  structure: Structure;
  /** A job card; `desc` = its description rows, rendered inside the card. */
  renderJob: (index: number, desc: number[]) => ReactNode;
  /** The existing editable row (env, comment — and every header row once expanded). */
  renderLine: (index: number) => ReactNode;
  /** A divider (1px rule) or blank (gap) row, controls on hover/focus only. */
  renderQuiet: (index: number, style: "divider" | "blank") => ReactNode;
}) {
  const [headerOpen, setHeaderOpen] = useState(false);
  // collapsed sections, by the heading row's id (ids are stable while the page is open)
  const [closed, setClosed] = useState<Set<number>>(new Set());
  const toggleSection = (id: number) =>
    setClosed((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const { header, headerSummary } = structure;
  const summary = [headerSummary.title, headerSummary.audited && `Audited: ${headerSummary.audited}`].filter(Boolean).join(" · ");

  return (
    <div className="space-y-2" data-testid="structured-rows">
      {header.length > 0 && (
        <div className="rounded-lg border border-pi-border bg-pi-card px-2.5 py-1.5" data-testid="file-header">
          <button type="button" className={cn(disclosureCls, "w-full")} aria-expanded={headerOpen} onClick={() => setHeaderOpen((o) => !o)} data-testid="file-header-toggle">
            {headerOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" aria-hidden />}
            <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-pi-text-muted">File header</span>
            <span className="min-w-0 flex-1 truncate text-xs text-pi-text-muted">{summary || `${header.length} ${header.length === 1 ? "line" : "lines"}`}</span>
          </button>
          {headerOpen && <div className="mt-1.5 space-y-1.5">{header.map((i) => <div key={rows[i].id}>{renderLine(i)}</div>)}</div>}
        </div>
      )}
      {structure.sections.map((sec) => {
        const id = sec.heading === null ? null : rows[sec.heading].id;
        const open = id === null || !closed.has(id);
        const body = (
          <div className="space-y-2">
            {sec.items.map((it) =>
              it.type === "job" ? (
                <div key={rows[it.index].id}>{renderJob(it.index, it.desc)}</div>
              ) : it.style === "divider" || it.style === "blank" ? (
                <div key={rows[it.index].id}>{renderQuiet(it.index, it.style)}</div>
              ) : (
                <div key={rows[it.index].id}>{renderLine(it.index)}</div>
              ),
            )}
          </div>
        );
        if (id === null) return <div key="top">{body}</div>;
        return (
          <section key={id} aria-label={sec.title} className="space-y-2 pt-1" data-testid="section">
            <button type="button" className={cn(disclosureCls, "w-full border-b border-pi-border pb-1")} aria-expanded={open} onClick={() => toggleSection(id)} data-testid="section-toggle">
              {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-pi-text-muted" aria-hidden />}
              <span className="min-w-0 truncate text-sm font-semibold tracking-wide text-pi-text [font-variant-caps:all-small-caps]">{sec.title}</span>
              <span className="text-xs text-pi-text-muted">
                · {sec.jobs} {sec.jobs === 1 ? "job" : "jobs"}
              </span>
            </button>
            {open && body}
          </section>
        );
      })}
    </div>
  );
}
