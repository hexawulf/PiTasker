// The diff diagram (B2's Builder preview reuses it for "diff vs live").
// The 3.x write flow (CrontabWriteProvider / useCrontabWrite) is gone: 4.0
// never writes a crontab, so there is no confirm-before-write dialog anymore.
import { useMemo } from "react";
import { diffLines, hunks } from "@/lib/diff";
import { cn } from "@/lib/utils";

export function DiffDiagram({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => hunks(diffLines(before, after)), [before, after]);
  return (
    <div className="max-h-[50vh] overflow-auto rounded-md border border-pi-border bg-pi-darker p-2 text-xs" data-testid="diff">
      {rows.map((d, i) =>
        d === null ? (
          <div key={i} className="px-2 py-0.5 text-pi-text-muted">⋯</div>
        ) : (
          <div key={i} className={cn("diff-line flex gap-2 px-2", d.kind === "add" && "diff-add", d.kind === "del" && "diff-del")}>
            <span aria-hidden className="w-4 shrink-0 select-none text-pi-text-muted">{d.kind === "add" ? "+" : d.kind === "del" ? "−" : " "}</span>
            <span className="sr-only">{d.kind === "add" ? "added: " : d.kind === "del" ? "removed: " : ""}</span>
            <span>{d.text || " "}</span>
          </div>
        ),
      )}
    </div>
  );
}
