// The Builder's 24 h timeline (4.0 B4): when every enabled job fires in a
// day, one lane per job, with the minutes where more than PILE_UP jobs fire
// marked on top. A job limited to some days (day of month, month, weekday)
// is drawn on its hours and labelled "not every day" — the worst case, the
// same one the pile-up lint uses. @reboot jobs are listed, not drawn.
import { useMemo } from "react";
import { parseJobLine, rowName, type BuilderDoc } from "@/lib/builder";
import { everyDay, hhmm, minutesOfDay, PILE_UP, pileUps, scheduleFields } from "@/lib/lint";

const DAY = 1440;

export function Timeline({ doc }: { doc: BuilderDoc }) {
  const { lanes, reboot, piles } = useMemo(() => {
    const lanes: { line: number; name: string; minutes: number[]; daily: boolean; fields: ReturnType<typeof scheduleFields> }[] = [];
    const reboot: { line: number; name: string }[] = [];
    doc.rows.forEach((row, i) => {
      if (row.kind !== "job") return;
      const parts = parseJobLine(row.text);
      if (!parts || parts.prefix !== "") return; // disabled jobs do not fire
      const name = rowName(doc.rows, i);
      if (parts.schedule === "@reboot") return void reboot.push({ line: i + 1, name });
      const f = scheduleFields(parts.schedule);
      if (f) lanes.push({ line: i + 1, name, minutes: minutesOfDay(f), daily: everyDay(f), fields: f });
    });
    const piles = pileUps(lanes, PILE_UP);
    return { lanes, reboot, piles };
  }, [doc]);

  const total = lanes.reduce((n, l) => n + l.minutes.length, 0);
  return (
    <div className="space-y-2 rounded-xl border border-pi-border bg-pi-card p-3" data-testid="timeline">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-pi-text-muted">
        24 h timeline{" "}
        <span className="font-normal normal-case">
          — {lanes.length} job{lanes.length === 1 ? "" : "s"}, {total} run{total === 1 ? "" : "s"} a day
          {piles.length > 0 && (
            <span className="text-pi-error" data-testid="timeline-pileups">
              , {piles.length} pile-up minute{piles.length === 1 ? "" : "s"} (&gt;{PILE_UP} jobs)
            </span>
          )}
        </span>
      </h3>
      {lanes.length === 0 ? (
        <p className="text-xs text-pi-text-muted">No enabled job runs on a schedule.</p>
      ) : (
        <div className="space-y-1">
          {/* the hour axis and the pile-up marks */}
          <svg viewBox={`0 0 ${DAY} 14`} preserveAspectRatio="none" className="block h-3.5 w-full" role="img" aria-label={piles.length > 0 ? `Pile-ups at ${piles.slice(0, 5).map((p) => hhmm(p.minute)).join(", ")}${piles.length > 5 ? " and more" : ""}` : "No pile-ups"}>
            {[0, 6, 12, 18].map((h) => (
              <rect key={h} x={h * 60} y={0} width={2} height={14} className="fill-pi-border" />
            ))}
            {piles.map((p) => (
              <rect key={p.minute} x={p.minute} y={0} width={4} height={14} className="fill-pi-error" data-testid="pileup-mark" />
            ))}
          </svg>
          <div className="flex justify-between font-mono text-[10px] text-pi-text-muted" aria-hidden>
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24</span>
          </div>
          {lanes.map((l) => (
            <div key={l.line} data-testid="timeline-lane" data-line={l.line}>
              <div className="flex min-w-0 items-baseline gap-1.5 text-[11px]">
                <span className="truncate text-pi-text" title={l.name}>
                  {l.name}
                </span>
                <span className="shrink-0 text-pi-text-muted">
                  {l.minutes.length === 1 ? hhmm(l.minutes[0]) : `${l.minutes.length}×`}
                  {!l.daily && " · not every day"}
                </span>
              </div>
              <svg viewBox={`0 0 ${DAY} 8`} preserveAspectRatio="none" className="block h-2 w-full rounded-sm bg-pi-darker" role="img" aria-label={`${l.name}: ${l.minutes.length === 1 ? `at ${hhmm(l.minutes[0])}` : `${l.minutes.length} runs a day`}`}>
                {l.minutes.length >= DAY / 2 ? (
                  <rect x={0} y={0} width={DAY} height={8} className={l.daily ? "fill-pi-accent" : "fill-pi-text-muted"} />
                ) : (
                  l.minutes.map((m) => <rect key={m} x={m} y={0} width={4} height={8} className={l.daily ? "fill-pi-accent" : "fill-pi-text-muted"} />)
                )}
              </svg>
            </div>
          ))}
        </div>
      )}
      {reboot.length > 0 && (
        <p className="text-[11px] text-pi-text-muted" data-testid="timeline-reboot">
          At boot: {reboot.map((r) => r.name).join(", ")}
        </p>
      )}
    </div>
  );
}
