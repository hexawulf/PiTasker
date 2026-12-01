// The Builder's output panel (4.0 B3): download, copy, install snippet and
// changes-only list. PiTasker never installs anything (Invariant R) — this
// only produces text. Full-file output (download / copy / install snippet)
// is REFUSED while a locked row exists (the hub never has the real value,
// so the file would ship [REDACTED] to the node) and for 3.x agents (their
// snapshot has no ordered lines); both refusals say which row and why.
// The changes-only list stays available for locked nodes: the operator
// applies it by hand in `crontab -e`.
import { useState } from "react";
import { Check, Copy, Download, ListChecks } from "lucide-react";
import { serialize, type BuilderDoc } from "@/lib/builder";
import { changesOnlyText, downloadName, fullFileText, installSnippet, redactedAdds } from "@/lib/output";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

export function BuilderOutput({
  doc,
  liveText,
  baseHash,
  nodeId,
  owner,
  hasLines,
  hasSource,
  lockedLineNos,
  waiting,
  installed,
}: {
  doc: BuilderDoc;
  /** The live file as text ("" for a node without a crontab). */
  liveText: string;
  baseHash: string;
  nodeId: string;
  owner: "zk" | "root";
  hasLines: boolean;
  hasSource: boolean;
  /** 1-based line numbers of the rows that hold [REDACTED]. */
  lockedLineNos: number[];
  waiting: boolean;
  /** exact: the node holds the generated file (hash or text); redacted-
   * unchecked: it matched only with its [REDACTED] lines redacted alike;
   * placeholder: the node's REAL file holds the literal [REDACTED] text. */
  installed: "exact" | "redacted-unchecked" | "placeholder" | null;
}) {
  const { toast } = useToast();
  const [showSnippet, setShowSnippet] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [copied, setCopied] = useState<"text" | "snippet" | "changes" | null>(null);

  const legacy = hasSource && !hasLines;
  const fullDisabled = lockedLineNos.length > 0 || legacy;
  const changesDisabled = legacy;
  const markCopied = (what: "text" | "snippet" | "changes") => {
    setCopied(what);
    setTimeout(() => setCopied(null), 1500);
  };

  const download = () => {
    const at = new Date().toISOString();
    const blob = new Blob([fullFileText(doc, at, baseHash)], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = downloadName(nodeId, owner, new Date());
    a.click();
    URL.revokeObjectURL(url);
  };

  const copy = async (what: "text" | "snippet" | "changes", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      markCopied(what);
      toast({ title: what === "text" ? "Copied the crontab text" : what === "snippet" ? "Copied the install snippet" : "Copied the changes-only list" });
    } catch {
      // clipboard needs a gesture: the text is visible next to the button
      toast({ title: "Copy failed", description: "Select the text in the panel and copy it yourself." });
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-pi-border bg-pi-card p-3" data-testid="builder-output">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-pi-text-muted">Output — you install it, PiTasker does not</h3>

      {lockedLineNos.length > 0 && (
        <p className="rounded-lg border border-pi-warning bg-pi-warning-soft p-2 text-xs text-pi-text" data-testid="output-locked">
          Full file output is off: {lockedLineNos.length === 1 ? `row ${lockedLineNos[0]} holds` : `rows ${lockedLineNos.join(", ")} hold`} [REDACTED] — the node
          redacted a secret in {lockedLineNos.length === 1 ? "that line" : "those lines"}, and the hub never has the real value. Use the changes-only list
          instead, or move the secret into a file the script sources.
        </p>
      )}
      {legacy && (
        <p className="rounded-lg border border-pi-warning bg-pi-warning-soft p-2 text-xs text-pi-text" data-testid="output-legacy">
          Output is off: this node runs a 3.x agent, whose snapshot has no ordered lines — a full file or line numbers cannot be built from it. Update the
          agent, then load the crontab again.
        </p>
      )}

      <div className="flex flex-wrap gap-1.5">
        <Button variant="outline" size="sm" onClick={download} disabled={fullDisabled} data-testid="download-crontab">
          <Download className="h-4 w-4" aria-hidden /> Download
        </Button>
        <Button variant="outline" size="sm" onClick={() => void copy("text", fullFileText(doc, new Date().toISOString(), baseHash))} disabled={fullDisabled} data-testid="copy-text">
          {copied === "text" ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} Copy text
        </Button>
        <Button variant="outline" size="sm" onClick={() => setShowSnippet((v) => !v)} disabled={fullDisabled} aria-expanded={showSnippet} data-testid="install-snippet-toggle">
          <Copy className="h-4 w-4" aria-hidden /> Install snippet
        </Button>
        <Button variant="outline" size="sm" onClick={() => setShowChanges((v) => !v)} disabled={changesDisabled} aria-expanded={showChanges} data-testid="changes-only-toggle">
          <ListChecks className="h-4 w-4" aria-hidden /> Changes only
        </Button>
      </div>

      {showSnippet && !fullDisabled && (
        <div className="space-y-1">
          <p className="text-xs text-pi-text-muted">
            Paste this on <span className="font-mono">{nodeId}</span> as {owner === "root" ? "a user that may sudo (it uses sudo for root's crontab)" : owner}. It
            backs the live crontab up, refuses if the node changed since this was loaded, shows the diff, and installs only after you answer y.
          </p>
          <pre tabIndex={0} role="region" aria-label="The install snippet" className="max-h-64 overflow-auto rounded-md border border-pi-border bg-pi-darker p-2 font-mono text-[11px] leading-4" data-testid="install-snippet">
            {installSnippet(doc, nodeId, owner, baseHash)}
          </pre>
          <Button variant="outline" size="sm" onClick={() => void copy("snippet", installSnippet(doc, nodeId, owner, baseHash))} data-testid="copy-snippet">
            {copied === "snippet" ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} Copy snippet
          </Button>
        </div>
      )}

      {showChanges && !changesDisabled && (
        <div className="space-y-1">
          <p className="text-xs text-pi-text-muted">For `crontab -e`, by hand: the line numbers are the live file&apos;s.</p>
          {redactedAdds(liveText, serialize(doc)).length > 0 && (
            <p className="rounded-lg border border-pi-warning bg-pi-warning-soft p-2 text-xs text-pi-text" data-testid="changes-redacted-add">
              This list adds a line that holds {"[REDACTED]"} (a moved locked row is deleted and added again). The hub never has the real value: type it on the node
              yourself, or move the secret into a file the script sources. Typed as shown, the node gets the placeholder.
            </p>
          )}
          <pre tabIndex={0} role="region" aria-label="The changes-only list" className="max-h-64 overflow-auto rounded-md border border-pi-border bg-pi-darker p-2 font-mono text-[11px] leading-4" data-testid="changes-only">
            {changesOnlyText(liveText, serialize(doc))}
          </pre>
          <Button variant="outline" size="sm" onClick={() => void copy("changes", changesOnlyText(liveText, serialize(doc)))} data-testid="copy-changes">
            {copied === "changes" ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} Copy changes
          </Button>
        </div>
      )}

      {waiting && (
        <p className="rounded-lg border border-pi-border bg-pi-darker p-2 text-xs text-pi-text-muted" data-testid="verify-status">
          Waiting for install — run the snippet (or apply the changes) on <span className="font-mono">{nodeId}</span>. This closes itself when the node&apos;s
          crontab matches this draft.
        </p>
      )}
      {installed === "placeholder" && (
        <p className="rounded-lg border border-pi-error bg-pi-error-soft p-2 text-xs text-pi-text" data-testid="verify-status" data-result="placeholder">
          Installed, but broken: the node&apos;s crontab holds the literal [REDACTED] placeholder (its hash equals this file, which has the placeholder in it). Put the
          real value back on the node, or move the secret into a file the script sources. The draft is closed.
        </p>
      )}
      {installed && installed !== "placeholder" && (
        <p className="rounded-lg border border-pi-success bg-pi-success-soft p-2 text-xs text-pi-text" data-testid="verify-status" data-result={installed}>
          {installed === "exact" ? (
            <>Installed ✓ — the node&apos;s crontab matches this draft. The draft is closed.</>
          ) : (
            <>
              Installed ✓ (redacted lines unchecked) — the node&apos;s crontab matches this draft except for the [REDACTED] values, which the hub never sees.
              Check on the node that each one holds the real value, not the placeholder. The draft is closed.
            </>
          )}
        </p>
      )}
    </div>
  );
}
