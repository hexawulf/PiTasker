import { useMemo } from "react";
import { Link } from "wouter";
import { Eye } from "lucide-react";
import type { FleetResponse } from "@shared/fleet";
import { Skeleton } from "@/components/ui/skeleton";
import { useHostTimeZone } from "@/hooks/use-meta";
import { buildRows } from "@/lib/fleet";
import { HostSection } from "@/pages/fleet";

/**
 * Tasks for a node other than the hub: what its agent reports, read-only.
 * Agents never write (AGENTS.md, plan P3), so there is no run, edit or new task here.
 */
export default function RemoteTasks({ hostId, fleet }: { hostId: string; fleet: FleetResponse | undefined }) {
  const hubTz = useHostTimeZone();
  const host = fleet?.hosts.find((h) => h.id === hostId);
  const hub = fleet?.hosts.find((h) => h.local);
  const rows = useMemo(() => (fleet ? buildRows(fleet).filter((r) => r.hostId === hostId) : []), [fleet, hostId]);

  return (
    <section aria-labelledby="tasks-heading" className="space-y-4" data-testid="remote-tasks" data-host={hostId}>
      <div>
        <h2 id="tasks-heading" className="text-2xl font-bold text-pi-text">
          Tasks
        </h2>
        <p className="text-sm text-pi-text-muted" data-testid="task-counts">
          {host ? `${rows.length} scheduled job${rows.length === 1 ? "" : "s"} on ${host.label} · read-only` : "Loading the node…"}
        </p>
      </div>
      {!fleet && <Skeleton className="h-40 w-full bg-pi-card" />}
      {host && (
        <>
          <p className="flex items-start gap-2 rounded-lg border border-pi-border bg-pi-card p-3 text-sm text-pi-text" data-testid="remote-readonly">
            <Eye className="mt-0.5 h-4 w-4 shrink-0 text-pi-text-muted" aria-hidden />
            <span>
              {host.label} reports its jobs through a read-only PiTasker agent. To create, edit or run tasks, switch the node to the hub
              {hub ? ` (${hub.label})` : ""}.{" "}
              <Link href={`/fleet?host=${encodeURIComponent(host.id)}`} className="text-pi-accent-text underline">
                Open in Fleet
              </Link>
            </span>
          </p>
          <HostSection host={host} rows={rows} hubTz={hubTz} filtered={false} />
        </>
      )}
    </section>
  );
}
