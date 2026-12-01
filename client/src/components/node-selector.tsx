import { useQuery } from "@tanstack/react-query";
import { Server } from "lucide-react";
import type { FleetHost, FleetResponse } from "@shared/fleet";
import { FLEET_KEY, UP } from "@/lib/fleet";
import { HUB_ID } from "@/lib/selected-host";
import { cn } from "@/lib/utils";

/** The fleet (same query and cache as the Fleet page). */
export function useFleet() {
  return useQuery<FleetResponse>({ queryKey: FLEET_KEY, staleTime: 60_000, refetchInterval: 5 * 60_000 });
}

function optionLabel(h: FleetHost): string {
  const tags = [h.local ? "hub" : "read-only", UP.has(h.status) ? "" : h.status, h.production ? "production" : ""].filter(Boolean);
  return `${h.label} · ${tags.join(", ")}`;
}

/** "Node: <host>" at the top of Tasks. Hidden while there is only the hub. */
export function NodeSelector({ hosts, value, onChange }: { hosts: FleetHost[]; value: string; onChange: (id: string) => void }) {
  if (hosts.length < 2) return null;
  const known = hosts.some((h) => h.id === value);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-pi-border bg-pi-card px-3 py-2" data-testid="node-selector">
      <Server className="h-4 w-4 text-pi-text-muted" aria-hidden />
      <label htmlFor="node-select" className="text-sm font-medium text-pi-text">
        Node
      </label>
      <select
        id="node-select"
        value={known ? value : HUB_ID}
        onChange={(e) => onChange(e.target.value)}
        className={cn("h-9 min-w-0 flex-1 rounded-md border border-pi-border bg-pi-input px-2 text-sm text-pi-text sm:flex-none sm:max-w-none max-w-[60vw]")}
        data-testid="node-select"
      >
        {hosts.map((h) => (
          <option key={h.id} value={h.id}>
            {optionLabel(h)}
          </option>
        ))}
      </select>
    </div>
  );
}
