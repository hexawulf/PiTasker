// The Builder's Lint panel (4.0 B4): warnings on the generated crontab.
// Advice only — it never blocks the output.
import { AlertTriangle, Check } from "lucide-react";
import type { Lint } from "@/lib/lint";

export function LintPanel({ lints }: { lints: Lint[] }) {
  return (
    <div className="space-y-2 rounded-xl border border-pi-border bg-pi-card p-3" data-testid="lint-panel">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-pi-text-muted">
        Lint {lints.length > 0 && <span className="font-normal normal-case">— {lints.length} warning{lints.length === 1 ? "" : "s"}, advice only</span>}
      </h3>
      {lints.length === 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-pi-text-muted" data-testid="lint-clean">
          <Check className="h-3.5 w-3.5 text-pi-success" aria-hidden /> No warnings.
        </p>
      ) : (
        <ul className="space-y-1">
          {lints.map((l, i) => (
            <li key={`${l.line}-${l.code}-${i}`} className="flex items-start gap-1.5 text-xs text-pi-text" data-testid="lint-item" data-code={l.code} data-line={l.line}>
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pi-warning" aria-hidden />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-mono text-pi-text-muted">line {l.line}</span> {l.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
