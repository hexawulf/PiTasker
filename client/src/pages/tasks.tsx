// The Tasks tab (4.0): the Crontab Builder. One screen, three parts —
// the source bar (node × owner, or a new blank crontab), the rows (one card
// per job, env/comment/blank rows in between, byte-exact round trip), and the
// preview (the generated file plus the diff against the live one).
//
// PiTasker never installs anything (Invariant R): the Builder edits a DRAFT
// saved on the hub (PUT /api/drafts), and B3 adds the output (download/copy/
// install snippet) the operator runs themselves. A row holding [REDACTED] is
// locked: the hub never has the real value, so it can only be read, never
// edited or rebuilt.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Copy, Lock, Plus, Trash2 } from "lucide-react";
import type { CrontabSource, ScriptInfo } from "@shared/fleet";
import { describeCron, nextRuns, parseCron } from "@shared/cron";
import { ApiError, api } from "@/lib/api";
import { TypingInput } from "@/components/typing-input";
import {
  editedRowText,
  isLineSchedule,
  nameComment,
  newRow,
  parseJobLine,
  REDACTED_MARK,
  rowsFromDraft,
  rowsFromLegacy,
  rowsFromLines,
  rowKindOf,
  rowName,
  serialize,
  type BuilderDoc,
  type BuilderRow,
  type RowKind,
} from "@/lib/builder";
import { installFileText, lockedRows, sha256Hex, withoutHeader } from "@/lib/output";
import { CommandComposer, scriptOptions } from "@/components/command-composer";
import { BuilderOutput } from "@/components/builder-output";
import { LintPanel } from "@/components/lint-panel";
import { Timeline } from "@/components/timeline";
import { lintDoc } from "@/lib/lint";
import { contextLine, structureOf } from "@/lib/structure";
import { disclosureCls, StructuredRows } from "@/components/structured-rows";
import { formatRunTime } from "@/lib/format";
import { NodeSelector, useFleet } from "@/components/node-selector";
import { DiffDiagram } from "@/components/diff-dialog";
import { WhenBuilder } from "@/components/when-builder";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useHostTimeZone } from "@/hooks/use-meta";
import { useToast } from "@/hooks/use-toast";
import { HUB_ID, readStoredHost, selectedHost, storeHost } from "@/lib/selected-host";
import { cn } from "@/lib/utils";

const OWNERS = ["zk", "root"] as const;
type Owner = (typeof OWNERS)[number];
const selectCls = "h-9 rounded-md border border-pi-border bg-pi-input px-2 text-sm text-pi-text";

// The rows view (4.0.2): "jobs" = grouped and collapsed (StructuredRows),
// "lines" = the flat row editor. Presentation only — the same rows either way.
type View = "jobs" | "lines";
const VIEW_KEY = "pitasker:tasks-view";
const EXPANDED_KEY = "pitasker:tasks-expanded";
function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "lines" ? "lines" : "jobs";
  } catch {
    return "jobs";
  }
}
function readExpanded(): Set<string> {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(EXPANDED_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

type DraftResponse = { node: string; owner: string; baseHash: string; doc: { lines: { kind: RowKind; text: string }[]; trailingNewline: boolean }; updatedAt: string };

export default function TasksPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const fleet = useFleet();
  const hubTz = useHostTimeZone();
  const qc = useQueryClient();
  const { toast } = useToast();

  const hostId = selectedHost(search, readStoredHost());
  const ownerParam = new URLSearchParams(search).get("owner");
  const owner: Owner = ownerParam === "root" ? "root" : "zk";
  const [blank, setBlank] = useState(false);

  const hosts = useMemo(() => fleet.data?.hosts ?? [], [fleet.data]);
  // no silent fallback: a stale ?host= / localStorage id shows an error, never
  // the hub's crontab (which would then autosave to the wrong node's draft)
  const host = (hostId === HUB_ID ? hosts.find((h) => h.local) : hosts.find((h) => h.id === hostId)) ?? null;
  const unknownHost = !!fleet.data && !host;

  const setTarget = (id: string, own: Owner) => {
    // a switch leaves "New blank": the other node opens as its draft or live
    // file, never as an empty blank whose first edit replaces its draft (r6 #4)
    setBlank(false);
    storeHost(id);
    const p = new URLSearchParams();
    if (id !== HUB_ID) p.set("host", id);
    if (own !== "zk") p.set("owner", own);
    const s = p.toString();
    navigate(`/tasks${s ? `?${s}` : ""}`, { replace: true });
  };

  // the live crontab of node × owner
  const source = useMemo(
    () => host?.snapshot?.sources.find((s): s is CrontabSource => s.kind === "crontab" && s.owner === owner) ?? null,
    [host, owner],
  );
  const hasLines = !!source?.lines;
  const legacy = useMemo(() => (source && !hasLines ? rowsFromLegacy(source) : null), [source, hasLines]);
  const liveDoc: BuilderDoc | null = useMemo(() => {
    if (!source) return null;
    if (hasLines) return rowsFromLines(source.lines!, source.trailingNewline ?? true);
    return legacy!.doc;
  }, [source, hasLines, legacy]);
  const liveText = useMemo(() => (liveDoc ? serialize(liveDoc) : ""), [liveDoc]);

  // the saved draft of node × owner (autosaved below)
  const draft = useQuery({
    queryKey: ["/api/drafts", hostId, owner],
    queryFn: () => api<DraftResponse>("GET", `/api/drafts/${hostId}/${owner}`),
    retry: false,
    enabled: !!fleet.data,
  });

  // ─── the document being edited ────────────────────────────────────────────
  // Derived on a key change (host × owner × blank), not in an effect: the doc
  // is (a) the saved draft when there is one, (b) else the live rows, (c) else
  // empty. The draft query is settled before the rows render, so the choice is
  // deterministic; once edited, the doc belongs to the key until it changes.
  const key = `${hostId}/${owner}/${blank}`;
  const [state, setState] = useState<{ key: string; doc: BuilderDoc; baseHash: string } | null>(null);
  const draftSettled = blank || draft.isSuccess || draft.isError;
  // What the doc loads with, and the base hash it must KEEP saving against: a
  // draft loaded from hash X stays tied to X even after the live file moves to
  // Y (that is what makes the stale banner and B3's install check honest).
  const initial = useMemo(() => {
    // a blank build still replaces the node's WHOLE crontab: its base is the
    // live hash, so the snippet refuses if the node changed (B3 review r1 #2)
    if (blank) return { doc: { rows: [], trailingNewline: true }, baseHash: source?.hash ?? "" };
    if (draft.data?.doc && hostId === draft.data.node && owner === draft.data.owner) return { doc: rowsFromDraft(draft.data.doc.lines, draft.data.doc.trailingNewline), baseHash: draft.data.baseHash };
    if (liveDoc) return { doc: liveDoc, baseHash: source?.hash ?? "" };
    return { doc: { rows: [], trailingNewline: true }, baseHash: "" };
  }, [key, draft.data, liveDoc, blank, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const doc = state?.key === key ? state.doc : initial.doc;
  const baseHash = state?.key === key ? state.baseHash : initial.baseHash;
  const setDoc = (d: BuilderDoc) => setState({ key, doc: d, baseHash });
  const resetDoc = () => setState(null);

  const rows = useMemo(() => doc.rows, [doc]);
  const setRows = (updater: (rows: BuilderRow[]) => BuilderRow[]) => setDoc({ ...doc, rows: updater(doc.rows) });

  const patchRow = (id: number, text: string) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, text, locked: text.includes(REDACTED_MARK) } : r)));

  // ─── draft autosave (debounced) ───────────────────────────────────────────
  // Each save carries its own node/owner, so a save that lands after a switch
  // still goes to the draft it was made for. On success the draft query is set
  // from what was saved (the PUT answers without the doc): later edits —
  // including a revert to the live file — keep saving, and Discard and the
  // stale banner see the draft that now exists (B2 review r3 M1).
  type DraftSave = { host: string; owner: Owner; sig: string; body: { baseHash: string; doc: DraftResponse["doc"] } };
  const saveDraft = useMutation({
    mutationFn: (v: DraftSave) => api<Omit<DraftResponse, "doc">>("PUT", `/api/drafts/${v.host}/${v.owner}`, v.body),
    onSuccess: (res, v) => {
      lastSaved.current = v.sig;
      qc.setQueryData<DraftResponse>(["/api/drafts", v.host, v.owner], { ...res, doc: v.body.doc });
    },
  });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<DraftSave | null>(null);
  const lastSaved = useRef<string | null>(null);
  const flushSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const p = pending.current;
    pending.current = null;
    if (p) saveDraft.mutate(p);
  };
  const dropPendingSave = () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pending.current = null;
  };
  const serialized = useMemo(() => (doc ? serialize(doc) : ""), [doc]);
  const pristine = doc && liveDoc ? serialized === liveText : blank ? rows.length === 0 : true;
  useEffect(() => {
    if (!doc || state?.key !== key || unknownHost) return;
    if (pristine && !draft.data) return; // nothing to save yet
    const body = { baseHash, doc: { lines: doc.rows.map((r) => ({ kind: r.kind, text: r.text })), trailingNewline: doc.trailingNewline } };
    const sig = `${hostId}/${owner}\0${JSON.stringify(body)}`;
    if (sig === lastSaved.current) return; // already saved (also stops a save → cache update → save loop)
    pending.current = { host: hostId, owner, sig, body };
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 800);
  }, [serialized, pristine, doc, state, key, unknownHost, draft.data, baseHash]); // eslint-disable-line react-hooks/exhaustive-deps
  // A switch (node, owner, New blank) or leaving the page saves the pending
  // edit at once instead of dropping it (r3 minor 6).
  useEffect(() => () => flushSave(), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const discardDraft = async () => {
    if (!blank) {
      // an edit still waiting for its autosave must not re-create what we
      // discard; it is queued again if the discard fails
      const waiting = pending.current;
      dropPendingSave();
      // the explicit "Discard draft" button: the saved draft goes away. Only
      // a 404 means it is already gone; any other failure leaves it on the
      // hub, so the page must not pretend (it would come back on reload)
      try {
        await api("DELETE", `/api/drafts/${hostId}/${owner}`);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) {
          if (waiting) saveDraft.mutate(waiting);
          toast({ title: "Could not discard the draft", description: "The hub still holds it and nothing changed. Try again." });
          return;
        }
      }
      qc.setQueryData(["/api/drafts", hostId, owner], null);
    } else {
      // leaving a blank: save its pending edit FIRST, then refetch the draft,
      // so the page shows what the hub really holds (r6 #5)
      const p = pending.current;
      dropPendingSave();
      if (p) await saveDraft.mutateAsync(p).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: ["/api/drafts", hostId, owner] });
    }
    setBlank(false);
    resetDoc();
  };

  // ─── stale draft: the node's crontab moved after the draft was started ────
  // The snippet of a stale draft refuses on the node (its base hash is the
  // old file), so the banner offers the two ways out:
  //   Load the live file → the draft is discarded (asks first: edits are lost)
  //   Keep my edits      → same rows, base = the live hash; the autosave
  //                        stores it (the banner goes once the hub has it),
  //                        and the diff shows what installing would change,
  //                        including undoing the out-of-band edit.
  // (A draft equal to the new file never shows the banner: the install check
  // below closes it.)
  const [confirmLoadLive, setConfirmLoadLive] = useState(false);
  const [loadingLive, setLoadingLive] = useState(false);
  const loadLiveFile = async () => {
    setLoadingLive(true);
    try {
      await discardDraft();
    } finally {
      setLoadingLive(false);
      setConfirmLoadLive(false);
    }
  };
  const keepEditsOnLive = () => {
    if (source?.hash) setState({ key, doc, baseHash: source.hash });
  };

  // ─── verify loop (B3): waiting for install / Installed ✓ ──────────────────
  // A draft is OPEN when the node's crontab could match it (4.0 lines). The
  // draft's generated file — exactly what the snippet installs — is hashed
  // and compared with the node's snapshot hash on every fleet refetch:
  //   - differs        → "waiting for install"
  //   - matches, and the draft was NOT loaded from that same hash → the
  //     operator installed it (or the node moved to it out of band):
  //     "Installed ✓", and the draft is closed (deleted) so the live file
  //     is the source of truth again.
  //   - matches and the draft was loaded from it → the draft never differed
  //     (a revert): nothing to install, nothing to close.
  const [installState, setInstallState] = useState<{ text: string; hash: string } | null>(null);
  useEffect(() => {
    let live = true;
    const text = installFileText(doc);
    sha256Hex(text)
      .then((hash) => live && setInstallState({ text, hash }))
      .catch(() => live && setInstallState(null));
    return () => {
      live = false;
    };
  }, [doc]);
  const liveHash = !blank && hasLines ? source?.hash : undefined;
  // only trust the hash while it is the hash of THIS doc's text (the digest
  // is async: a draft loading right after the live rows would otherwise
  // compare the live hash against itself and look "installed")
  const generatedText = installFileText(doc);
  const installHash = installState?.text === generatedText ? installState.hash : null;
  const draftOpen = !blank && !!draft.data && !!liveHash && installHash !== null;

  // installed = the node holds exactly what the snippet installs (hash), or
  // the same text: under PiTasker's header comment (the downloaded file; its
  // time differs per download, so only the text can be compared), or with
  // its locked rows redacted alike (changes-only applied by hand: the hub
  // never has the real value, so the hash cannot match)
  const matchesLive = installHash === liveHash || (hasLines && withoutHeader(liveText) === withoutHeader(generatedText));
  const installDone = draftOpen && matchesLive && baseHash !== liveHash;
  const waitingForInstall = draftOpen && !matchesLive;
  // Installed ✓ belongs to ONE install (key × the hash the node moved to) and
  // shows only while nothing new has been edited (B3 review r1 #1): the page
  // then starts over from the installed file — the live rows, with the new
  // live hash as the base — so the next edit saves a fresh draft that waits
  // for ITS install, and its snippet checks against the right hash.
  // What the match proves when the file holds [REDACTED] lines (the agent
  // hashes the REAL file, the hub only sees the redacted text):
  //   hash match      → the node holds the literal placeholder: broken
  //                     (B4 review r1 #2)
  //   text match only → the redacted lines may hold the real values or the
  //                     placeholder: unchecked (B3 review r3 #2)
  //   no [REDACTED]   → exact
  type InstallResult = "exact" | "redacted-unchecked" | "placeholder";
  const [installedFor, setInstalledFor] = useState<{ key: string; hash: string; result: InstallResult } | null>(null);
  const closing = useRef<string | null>(null);
  useEffect(() => {
    if (!installDone || !liveHash) return;
    const once = `${key}\0${liveHash}`;
    if (closing.current === once) return;
    closing.current = once;
    const redacted = generatedText.includes(REDACTED_MARK);
    setInstalledFor({ key, hash: liveHash, result: !redacted ? "exact" : installHash === liveHash ? "placeholder" : "redacted-unchecked" });
    // close the draft: the node now IS this content
    dropPendingSave();
    qc.setQueryData(["/api/drafts", hostId, owner], null);
    resetDoc();
    void api("DELETE", `/api/drafts/${hostId}/${owner}`).catch(() => {
      /* already gone */
    });
  }, [installDone, key, liveHash]); // eslint-disable-line react-hooks/exhaustive-deps -- once per install (closing guards it); hostId/owner/qc are stable for the key
  const installVerified = installedFor?.key === key && installedFor.hash === liveHash && pristine && !draft.data;
  // poll the fleet while a draft waits for its install to land
  useEffect(() => {
    if (!waitingForInstall) return;
    const t = setInterval(() => void fleet.refetch(), 20_000);
    return () => clearInterval(t);
  }, [waitingForInstall]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── row helpers ──────────────────────────────────────────────────────────
  const scripts: ScriptInfo[] = useMemo(() => scriptOptions((host?.snapshot?.sources ?? []).flatMap((s) => (s.kind === "crontab" || s.kind === "etc-crontab" || s.kind === "cron.d" ? s.entries : []))), [host]);
  const lints = useMemo(() => lintDoc(doc, scripts, undefined, owner), [doc, scripts, owner]);
  const usedMinutes = useMemo(() => {
    const out: number[] = [];
    for (const r of rows) {
      const p = parseJobLine(r.text);
      if (!p) continue;
      const c = parseCron(p.schedule);
      if (c.ok && c.fields) out.push(...c.fields[0].values);
    }
    return out;
  }, [rows]);
  const tz = host?.tz ?? hubTz;

  // ─── the view: Jobs (grouped) or All lines (flat) ─────────────────────────
  const [view, setViewState] = useState<View>(readView);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: the choice lasts until reload */
    }
  };
  const structure = useMemo(() => structureOf(rows), [rows]);
  // Expanded job cards, remembered for the browser session. A job's key is
  // the line it was LOADED with (stable across fleet refetches and its own
  // edits), or its row id for a row made on this page; nth tells identical
  // lines apart.
  const [expanded, setExpanded] = useState<Set<string>>(readExpanded);
  const jobKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return rows.map((r) => {
      if (r.kind !== "job") return "";
      const base = `${hostId}/${owner}:${r.original ?? `new:${r.id}`}`;
      const nth = seen.get(base) ?? 0;
      seen.set(base, nth + 1);
      return `${base}#${nth}`;
    });
  }, [rows, hostId, owner]);
  const setJobExpanded = (k: string, open: boolean) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (open) next.add(k);
      else next.delete(k);
      try {
        sessionStorage.setItem(EXPANDED_KEY, JSON.stringify([...next].slice(-500)));
      } catch {
        /* private mode: remembered until reload */
      }
      return next;
    });

  const moveRow = (i: number, dir: -1 | 1) =>
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  // a locked row holds [REDACTED]: a copy would carry the placeholder, never
  // the value (B3 review r2 #2), so it is not duplicated or copied to a node
  const refuseLocked = () =>
    toast({ title: "This row is locked", description: "It holds a redacted secret ([REDACTED]); the hub never has the real value. Copy the line on the node itself." });
  const duplicateRow = (i: number) => {
    if (rows[i]?.locked) return refuseLocked();
    setRows((rs) => {
      const copy = newRow(rs[i].kind, rs[i].text);
      return [...rs.slice(0, i + 1), copy, ...rs.slice(i + 1)];
    });
  };

  const deleteRow = (i: number) => setRows((rs) => rs.filter((_, j) => j !== i));

  const addRow = (kind: RowKind) => {
    if (kind === "job") {
      // one row = one line: the job and its # name: comment are separate rows
      const job = newRow("job", "0 0 * * * /bin/true");
      setRows((rs) => [...rs, newRow("comment", nameComment("new job")), job]);
      setJobExpanded(`${hostId}/${owner}:new:${job.id}#0`, true); // a new job opens in its editor
      return;
    }
    const text = kind === "env" ? "MAILTO=\"\"" : kind === "comment" ? "# a comment" : "";
    setRows((rs) => [...rs, newRow(kind, text)]);
  };

  // Copy targets (B2 review r7 #6): only hosts that actually have a crontab
  // for that owner — offering the rest ended in a refusal that did not say
  // why (and a 3.x target still says so when it is picked: it has a crontab
  // source, just no lines[]). The open node × owner always stays in the list:
  // copying to it appends to this document.
  const copyTargets = useMemo(
    () =>
      hosts.flatMap((h) =>
        OWNERS.filter((o) => (h.id === hostId && o === owner) || h.snapshot?.sources.some((s) => s.kind === "crontab" && s.owner === o)).map((o) => ({ id: h.id, label: h.label, owner: o })),
      ),
    [hosts, hostId, owner],
  );

  // any failure ends in a toast, never an unhandled rejection (r6 #3)
  const copyToNode = (i: number, targetHost: string, targetOwner: Owner) =>
    copyToNodeUnsafe(i, targetHost, targetOwner).catch(() => toast({ title: "Could not copy", description: "The target's draft could not be read. Nothing was changed; try again." }));
  const copyToNodeUnsafe = async (i: number, targetHost: string, targetOwner: Owner) => {
    const row = rows[i];
    if (row?.locked) return refuseLocked();
    if (!blank && targetHost === hostId && targetOwner === owner) {
      // the open document IS that draft: append here, or the next autosave
      // would overwrite the hub copy and drop the row (r3 minor 2)
      setRows((rs) => [...rs, newRow(row.kind, row.text)]);
      toast({ title: `Copied to the end of this draft (${targetHost}/${targetOwner})` });
      return;
    }
    // append, never replace: an existing draft keeps its rows, base hash and
    // trailing-newline; without one, the copy lands on the target's LIVE rows
    // (so nothing is lost), or is refused when they cannot be rebuilt (3.x).
    let baseHash: string;
    let lines: { kind: RowKind; text: string }[];
    let trailingNewline: boolean;
    const existing = await api<DraftResponse | null>("GET", `/api/drafts/${targetHost}/${targetOwner}`).catch((e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return null; // simply no draft yet
      throw e; // a real failure must not look like "no draft"
    });
    if (existing?.doc) {
      lines = existing.doc.lines;
      baseHash = existing.baseHash;
      trailingNewline = existing.doc.trailingNewline;
    } else {
      const tHost = hosts.find((h) => h.id === targetHost);
      const tSource = tHost?.snapshot?.sources.find((src): src is CrontabSource => src.kind === "crontab" && src.owner === targetOwner);
      if (!tSource?.lines) {
        toast({ title: "Could not copy", description: "That node runs a 3.x agent: open its crontab in the Builder once first, then copy." });
        return;
      }
      lines = tSource.lines.map((l) => ({ kind: l.kind, text: l.text }));
      baseHash = tSource.hash ?? "";
      trailingNewline = tSource.trailingNewline ?? true;
    }
    try {
      await api("PUT", `/api/drafts/${targetHost}/${targetOwner}`, { baseHash, doc: { lines: [...lines, { kind: row.kind, text: row.text }], trailingNewline } });
      toast({ title: `Copied to the draft of ${targetHost}/${targetOwner}` });
    } catch {
      toast({ title: "Could not copy", description: "Saving the draft on the hub failed. Try again." });
    }
  };

  // A job's name lives in the # name: comment right above it (or gets one).
  // Renaming and renaming back leaves the file as it was (B2 review r5 #1):
  // a loaded name comment gets its loaded text back when its name does, and a
  // comment this page inserted goes away when the name returns to the one the
  // job gets without it. A locked comment is never edited (r5 #3).
  // An EMPTY name keeps the line for now: deleting it at once made the next
  // keystroke garble the field (the derived name echoed back mid-typing, B2
  // review r7 #2). The line goes away on blur, or turns into what is typed.
  const setName = (i: number, name: string) => {
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 100);
    if (!clean) return; // keep the # name: line until the field loses focus
    const prev = rows[i - 1];
    const isNameRow = prev?.kind === "comment" && /^#\s*name:\s*/i.test(prev.text);
    const derived = rowName([rows[i]], 0); // the name without a # name: comment
    if (isNameRow && prev.locked) {
      toast({ title: "This name is locked", description: "The # name: line holds a redacted value. Edit it on the node itself." });
      return;
    }
    if (isNameRow) {
      const loadedName = prev.original !== undefined ? /^#\s*name:\s*(.*?)\s*$/i.exec(prev.original.replace(/\r$/, ""))?.[1] : undefined;
      if (prev.original === undefined && clean === derived) setRows((rs) => rs.filter((r) => r.id !== prev.id));
      else if (loadedName !== undefined && clean === loadedName.replace(/\s+/g, " ").trim()) patchRow(prev.id, prev.original!);
      else patchRow(prev.id, nameComment(clean) + (prev.text.endsWith("\r") ? "\r" : ""));
    } else if (clean && clean !== derived) {
      setRows((rs) => [...rs.slice(0, i), newRow("comment", nameComment(clean)), ...rs.slice(i)]);
    }
  };

  // The name field lost focus still empty: NOW the # name: line goes away and
  // the job falls back to the name derived from its line.
  const nameBlurred = (i: number, typed: string) => {
    if (typed.replace(/\s+/g, " ").trim()) return;
    const prev = rows[i - 1];
    if (prev?.kind === "comment" && /^#\s*name:\s*/i.test(prev.text) && !prev.locked) setRows((rs) => rs.filter((r) => r.id !== prev.id));
  };

  // A free-text row (env, comment, blank, or a line cron can't parse) takes the
  // kind its text has (r5 #4): emptied → blank (an empty comment would fail
  // the draft schema and stop every autosave), a schedule → job (it gets a
  // card, never hides as a "comment"), NAME=… → env, anything else → comment.
  const setRowText = (r: BuilderRow, text: string) =>
    setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, text, kind: rowKindOf(text), locked: text.includes(REDACTED_MARK) } : x)));

  // Edits keep the line's own layout (separators, trailing space, CRLF) and an
  // edit that undoes itself restores the loaded text byte for byte (r4 M1).
  // The disabled marker stays in the prefix, so the schedule never gains a
  // second "#". A schedule is written only when it is a @macro or exactly
  // five fields that parse: a sixth field would otherwise slide into the
  // command (r4 M2).
  const setSchedule = (r: BuilderRow, expr: string) => {
    if (!isLineSchedule(expr)) return;
    const next = editedRowText(r, { schedule: expr });
    if (next !== null) patchRow(r.id, next);
  };
  const setCommand = (r: BuilderRow, command: string) => {
    const next = editedRowText(r, { command });
    if (next !== null) patchRow(r.id, next);
  };
  // A disabled line's prefix carries information ("# ", "#0 4 …", or a whole
  // "# DISABLED <date> (reason):" marker). Remember it, so disabling again
  // writes the original marker back instead of a bare "# ".
  const lastPrefix = useRef(new Map<number, string>());
  const toggleEnabled = (r: BuilderRow) => {
    const parts = parseJobLine(r.text);
    if (!parts) return;
    // only the marker changes: the rest of the line keeps its layout (r4 M1)
    if (parts.prefix) {
      lastPrefix.current.set(r.id, parts.prefix);
      patchRow(r.id, r.text.slice(parts.prefix.length));
    } else {
      patchRow(r.id, `${lastPrefix.current.get(r.id) ?? "# "}${r.text}`);
    }
  };

  // ─── row renderers (shared by both views) ─────────────────────────────────
  // A job card. In the Jobs view it is collapsible and shows its description
  // rows inside; in All lines it is exactly the 4.0 card.
  const renderJob = (i: number, desc?: number[]) => {
    const r = rows[i];
    const k = jobKeys[i];
    return (
      <JobCard
        row={r}
        index={i}
        rows={rows}
        name={rowName(rows, i)}
        tz={tz}
        scripts={scripts}
        usedMinutes={usedMinutes}
        copyTargets={copyTargets}
        onMove={moveRow}
        onDuplicate={duplicateRow}
        onDelete={deleteRow}
        onName={setName}
        onNameBlur={nameBlurred}
        onSchedule={(expr) => setSchedule(r, expr)}
        onCommand={(cmd) => setCommand(r, cmd)}
        onToggle={() => toggleEnabled(r)}
        onCopy={copyToNode}
        onRawText={(text) => setRowText(r, text)}
        collapsed={desc === undefined ? undefined : !expanded.has(k)}
        onToggleCollapsed={() => setJobExpanded(k, !expanded.has(k))}
        description={desc && desc.length > 0 ? <JobDescription rows={desc.map((j) => rows[j])} onText={setRowText} /> : null}
      />
    );
  };
  // An env, comment or blank row: the 4.0 flat row editor.
  const renderLine = (i: number) => {
    const r = rows[i];
    return (
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-pi-border bg-pi-card px-2.5 py-1.5" data-testid={`${r.kind}-row`}>
        <span className="w-14 shrink-0 text-[10px] font-semibold uppercase tracking-wide text-pi-text-muted">{r.kind}</span>
        {r.kind === "blank" ? (
          <span className="text-xs text-pi-text-muted">(blank line)</span>
        ) : (
          <Input
            aria-label={`${r.kind} line`}
            className="min-w-0 flex-1 bg-transparent font-mono text-xs"
            value={r.text}
            onChange={(e) => setRowText(r, e.target.value)}
            spellCheck={false}
            autoComplete="off"
            disabled={r.locked}
          />
        )}
        {r.locked && <LockedBadge />}
        <RowActions index={i} last={i === rows.length - 1} onMove={moveRow} onDuplicate={duplicateRow} onDelete={deleteRow} />
      </div>
    );
  };
  // Jobs view: a divider is a 1px rule, a blank line a small gap; their row
  // controls show on hover or keyboard focus only.
  const renderQuiet = (i: number, style: "divider" | "blank") => (
    <div className={cn("group relative flex items-center rounded px-1 focus-within:bg-pi-card hover:bg-pi-card", style === "divider" ? "h-3" : "-my-1 h-2")} data-testid={style === "divider" ? "divider-line" : "blank-gap"}>
      {style === "divider" ? <div role="separator" aria-label={`divider line ${i + 1}`} className="h-px flex-1 bg-pi-border" /> : <div className="flex-1">
          <span className="sr-only">blank line {i + 1}</span>
        </div>}
      <RowActions index={i} last={i === rows.length - 1} onMove={moveRow} onDuplicate={duplicateRow} onDelete={deleteRow} className="absolute right-0 top-1/2 z-10 -translate-y-1/2 rounded-md bg-pi-card opacity-0 shadow-sm transition-opacity focus-within:opacity-100 group-hover:opacity-100" />
    </div>
  );

  if (fleet.isLoading) return <p className="p-4 text-sm text-pi-text-muted">Loading the fleet…</p>;
  if (fleet.isError) return <p className="p-4 text-sm text-pi-error">The fleet did not answer. Try a refresh.</p>;
  if (unknownHost)
    return (
      <section data-testid="builder">
        <p className="rounded-xl border border-pi-warning bg-pi-card p-4 text-sm text-pi-warning" data-testid="unknown-host">
          This node is not in the fleet (anymore). Pick one on the Fleet tab, or remove the ?host= parameter from the URL. Nothing was loaded or saved.
        </p>
      </section>
    );
  if (!draftSettled) return <p className="p-4 text-sm text-pi-text-muted" data-testid="builder-loading">Loading the saved draft…</p>;

  return (
    <section data-testid="builder">
      {/* ── Source bar ── */}
      <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-pi-border bg-pi-card p-3" data-testid="builder-source">
        <NodeSelector hosts={hosts} value={hostId} onChange={(id) => setTarget(id, owner)} />
        <label htmlFor="owner-select" className="text-sm font-medium text-pi-text">
          Owner
        </label>
        <select id="owner-select" className={selectCls} value={owner} onChange={(e) => setTarget(hostId, e.target.value as Owner)} data-testid="owner-select">
          {OWNERS.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <div role="group" aria-label="View" className="inline-flex rounded-md border border-pi-border p-0.5" data-testid="view-toggle">
          {(
            [
              ["jobs", "Jobs"],
              ["lines", "All lines"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn("rounded px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pi-accent", view === v ? "bg-pi-card-hover font-medium text-pi-text" : "text-pi-text-muted hover:text-pi-text")}
              data-testid={`view-${v}`}
            >
              {label}
            </button>
          ))}
        </div>
        <Button variant="outline" size="sm" onClick={() => { setBlank(true); resetDoc(); }} data-testid="new-blank">
          <Plus className="h-4 w-4" aria-hidden /> New blank crontab
        </Button>
        {(blank || draft.data) && (
          <Button variant="outline" size="sm" onClick={() => void discardDraft()} data-testid="discard-draft">
            <Trash2 className="h-4 w-4" aria-hidden /> {blank ? "Back to the live file" : "Discard draft"}
          </Button>
        )}
        <span className="ml-auto text-xs text-pi-text-muted" data-testid="draft-status">
          {saveDraft.isPending ? "Saving draft…" : saveDraft.isError ? "Draft not saved (retrying on the next edit)" : saveDraft.isSuccess ? "Draft saved" : ""}
        </span>
      </div>

      {!host && <p className="mb-4 text-sm text-pi-error">No node to build for. Add nodes on the Fleet tab.</p>}
      {blank && draft.data && (
        <p className="mb-4 rounded-lg border border-pi-warning p-2 text-xs text-pi-warning" data-testid="blank-overwrites">
          A saved draft exists for this node — your first edit replaces it. Use "Back to the live file" before editing to keep it.
        </p>
      )}
      {host && !source && !blank && <p className="mb-4 rounded-lg border border-pi-warning p-2 text-sm text-pi-warning">This node has no {owner} crontab. Start a blank one.</p>}
      {legacy && !blank && (
        <p className="mb-4 rounded-lg border border-pi-warning p-2 text-xs text-pi-warning" data-testid="legacy-warning">
          {legacy.warning}
        </p>
      )}
      {draft.data && !blank && source?.hash && draft.data.baseHash && draft.data.baseHash !== source.hash && (
        <div className="mb-4 space-y-2 rounded-lg border border-pi-warning p-2 text-xs text-pi-warning" data-testid="draft-stale">
          <p>
            The crontab on this node changed after this draft was started, so its install snippet would refuse. Load the live file (your edits are lost), or keep your edits on top of the new file and check the diff: installing replaces the whole file, so it also undoes the change made on the node.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setConfirmLoadLive(true)} disabled={saveDraft.isPending} data-testid="draft-stale-load">
              Load the live file
            </Button>
            <Button variant="outline" size="sm" onClick={keepEditsOnLive} disabled={saveDraft.isPending} data-testid="draft-stale-keep">
              Keep my edits
            </Button>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmLoadLive}
        onOpenChange={setConfirmLoadLive}
        title="Load the live file?"
        description={`The edits in this draft are lost. The rows load from the ${owner} crontab now on ${host?.label ?? hostId}.`}
        confirmLabel="Load the live file"
        pendingLabel="Loading…"
        pending={loadingLive}
        destructive
        onConfirm={() => void loadLiveFile()}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,38%)]">
        {/* ── Rows ── */}
        <div className="space-y-2">
          {rows.length === 0 && <p className="rounded-xl border border-dashed border-pi-border p-6 text-center text-sm text-pi-text-muted">No rows yet. Add a job below — or take the output on the right when you are done. A file with redacted (locked) rows only gets the changes-only output.</p>}
          {rows.length > 0 && (
            <p className="truncate text-xs text-pi-text-muted" data-testid="builder-context">
              {contextLine(owner, host?.label ?? hostId, structure)}
            </p>
          )}
          {view === "lines" ? (
            rows.map((r, i) => (r.kind === "job" ? <div key={r.id}>{renderJob(i)}</div> : <div key={r.id}>{renderLine(i)}</div>))
          ) : (
            <StructuredRows rows={rows} structure={structure} renderJob={renderJob} renderLine={renderLine} renderQuiet={renderQuiet} />
          )}
          <div className="flex flex-wrap gap-1.5 pt-1" role="group" aria-label="Add a row">
            <Button variant="outline" size="sm" onClick={() => addRow("job")} data-testid="add-job">
              <Plus className="h-4 w-4" aria-hidden /> Job
            </Button>
            <Button variant="outline" size="sm" onClick={() => addRow("env")}>
              <Plus className="h-4 w-4" aria-hidden /> Env line
            </Button>
            <Button variant="outline" size="sm" onClick={() => addRow("comment")}>
              <Plus className="h-4 w-4" aria-hidden /> Comment
            </Button>
            <Button variant="outline" size="sm" onClick={() => addRow("blank")}>
              <Plus className="h-4 w-4" aria-hidden /> Blank
            </Button>
          </div>
        </div>

        {/* ── Preview ── */}
        <div className="space-y-3 lg:sticky lg:top-4 lg:self-start" data-testid="builder-preview-col">
          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-pi-text-muted">Preview — the generated crontab</h3>
            <pre tabIndex={0} role="region" aria-label="The generated crontab" className="max-h-72 overflow-auto rounded-md border border-pi-border bg-pi-darker p-2 font-mono text-xs leading-5" data-testid="builder-preview">
              {serialized.split("\n").map((line, i) => (
                <div key={i} className={cn(line.startsWith("#") && "text-pi-text-muted", /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s/.test(line) && !line.startsWith("#") && "text-pi-accent-text")}>
                  {line || "\u00A0"}
                </div>
              ))}
            </pre>
          </div>
          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-pi-text-muted">
              Diff vs live {pristine && <span className="font-normal normal-case text-pi-text-muted">— identical</span>}
            </h3>
            {pristine ? (
              <p className="rounded-md border border-pi-border bg-pi-darker p-2 text-xs text-pi-text-muted" data-testid="diff-identical">
                No changes. Editing a row rewrites only that line; an unchanged file round-trips byte for byte.
              </p>
            ) : (
              <DiffDiagram before={blank ? "" : liveText} after={serialized} />
            )}
          </div>
          <Timeline doc={doc} />
          <LintPanel lints={lints} />
          <BuilderOutput
            doc={doc}
            liveText={liveText}
            baseHash={baseHash}
            nodeId={hostId}
            owner={owner}
            hasLines={hasLines}
            hasSource={!!source}
            lockedLineNos={lockedRows(doc.rows)}
            waiting={waitingForInstall && !installVerified}
            installed={installVerified ? (installedFor?.result ?? null) : null}
          />
          <p className="text-xs text-pi-text-muted">PiTasker never installs anything — Invariant R. The crontab stays read-only; you install the output yourself.</p>
        </div>
      </div>
    </section>
  );
}

function LockedBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-pi-warning px-2 py-0.5 text-[10px] text-pi-warning" title="The node redacted a secret in this line; the hub never has the real value. Move the secret into a file the script sources, or edit the line on the node itself.">
      <Lock className="h-3 w-3" aria-hidden /> locked — this line holds a redacted secret ({REDACTED_MARK})
    </span>
  );
}

// A job's description comments (Jobs view): a muted subtitle in the card,
// still editable in place. The field shows the text without its "# " — the
// row keeps its own prefix and a CRLF line its \r, so only the words change.
function JobDescription({ rows, onText }: { rows: BuilderRow[]; onText: (r: BuilderRow, text: string) => void }) {
  return (
    <div className="space-y-0.5" data-testid="job-description">
      {rows.map((r) => {
        const cr = r.text.endsWith("\r") ? "\r" : "";
        const body = cr ? r.text.slice(0, -1) : r.text;
        const prefix = /^\s*#\s?/.exec(body)?.[0] ?? "";
        return (
          <input
            key={r.id}
            aria-label="Job description"
            className="block h-6 w-full min-w-0 truncate rounded border border-transparent bg-transparent px-1 text-xs text-pi-text-muted hover:border-pi-border focus:border-pi-border focus:text-pi-text focus:outline-none disabled:cursor-not-allowed"
            value={body.slice(prefix.length)}
            onChange={(e) => onText(r, `${prefix || "# "}${e.target.value}${cr}`)}
            spellCheck={false}
            autoComplete="off"
            disabled={r.locked}
            title={r.locked ? "This line holds a redacted secret; edit it on the node itself." : undefined}
          />
        );
      })}
    </div>
  );
}

function RowActions({ index, last, onMove, onDuplicate, onDelete, className }: { index: number; last: boolean; onMove: (i: number, dir: -1 | 1) => void; onDuplicate: (i: number) => void; onDelete: (i: number) => void; className?: string }) {
  return (
    <span className={cn("ml-auto flex shrink-0 items-center gap-0.5", className)}>
      <button type="button" aria-label="Move up" disabled={index === 0} className="rounded p-1 text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-text disabled:opacity-30" onClick={() => onMove(index, -1)}>
        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
      </button>
      <button type="button" aria-label="Move down" disabled={last} className="rounded p-1 text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-text disabled:opacity-30" onClick={() => onMove(index, 1)}>
        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
      </button>
      <button type="button" aria-label="Duplicate" className="rounded p-1 text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-text" onClick={() => onDuplicate(index)}>
        <Copy className="h-3.5 w-3.5" aria-hidden />
      </button>
      <button type="button" aria-label="Delete row" className="rounded p-1 text-pi-text-muted hover:bg-pi-card-hover hover:text-pi-error" onClick={() => onDelete(index)}>
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
      </button>
    </span>
  );
}

function JobCard({
  row,
  index,
  rows,
  name,
  tz,
  scripts,
  usedMinutes,
  copyTargets,
  onMove,
  onDuplicate,
  onDelete,
  onName,
  onNameBlur,
  onSchedule,
  onCommand,
  onToggle,
  onCopy,
  onRawText,
  collapsed,
  onToggleCollapsed,
  description,
}: {
  row: BuilderRow;
  index: number;
  rows: BuilderRow[];
  name: string;
  tz: string;
  scripts: ScriptInfo[];
  usedMinutes: number[];
  copyTargets: { id: string; label: string; owner: Owner }[];
  onMove: (i: number, dir: -1 | 1) => void;
  onDuplicate: (i: number) => void;
  onDelete: (i: number) => void;
  onName: (i: number, name: string) => void;
  onNameBlur: (i: number, typed: string) => void;
  onSchedule: (expr: string) => void;
  onCommand: (command: string) => void;
  onToggle: () => void;
  onCopy: (i: number, host: string, owner: Owner) => void;
  onRawText: (text: string) => void;
  /** Jobs view only: undefined = the All lines card (never collapsible). */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** Jobs view: the description comments, shown inside the card. */
  description?: ReactNode;
}) {
  const parts = parseJobLine(row.text);
  const [target, setTarget] = useState("");
  const disabled = !!parts?.prefix;
  const schedule = parts?.schedule.replace(/^#\s*/, "") ?? "";
  // the collapsed summary: the schedule in words and the next run (host zone)
  const summary = useMemo(() => {
    if (collapsed !== true || !parts) return null;
    const when = parseCron(schedule).ok ? describeCron(schedule) : schedule;
    if (disabled) return { when, next: "disabled" };
    if (schedule === "@reboot") return { when, next: "at boot" };
    const next = parseCron(schedule).ok ? nextRuns(schedule, tz, 1)[0] : undefined;
    return { when, next: next ? `next ${formatRunTime(next, tz)}` : "" };
  }, [collapsed, schedule, disabled, tz, row.text]); // eslint-disable-line react-hooks/exhaustive-deps -- parts is derived from row.text
  if (row.locked || !parts) {
    // a locked job row is read-only, never rebuilt; an unparseable one keeps
    // its text editable as a raw line (nothing else would be safe to touch)
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-pi-border bg-pi-card px-3 py-2" data-testid="job-row">
        {description && <div className="w-full">{description}</div>}
        {row.locked ? (
          <>
            <code className="min-w-0 flex-1 truncate font-mono text-xs" title={row.text}>
              {row.text}
            </code>
            <LockedBadge />
          </>
        ) : (
          <Input
            aria-label="Job line (raw)"
            className="min-w-0 flex-1 bg-transparent font-mono text-xs"
            value={row.text}
            onChange={(e) => onRawText(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        )}
        <RowActions index={index} last={index === rows.length - 1} onMove={onMove} onDuplicate={onDuplicate} onDelete={onDelete} />
      </div>
    );
  }
  const others = usedMinutes; // includes this row; quiet-minute just avoids collisions
  if (collapsed !== undefined) {
    // Jobs view: one summary line; the chevron opens the 4.0 editor below it
    const label = `${name} — ${collapsed ? "show" : "hide"} the editor`;
    return (
      <article className={cn("rounded-xl border border-pi-border bg-pi-card", collapsed ? "px-3 py-2" : "space-y-2 p-3")} data-testid="job-row" data-collapsed={collapsed}>
        <div className="flex items-center gap-2">
          <button type="button" className={cn(disclosureCls, collapsed ? "flex-1" : "shrink-0 p-1")} aria-expanded={!collapsed} aria-label={label} onClick={onToggleCollapsed} data-testid="job-toggle">
            {collapsed ? <ChevronRight className="h-4 w-4 shrink-0 text-pi-text-muted" aria-hidden /> : <ChevronDown className="h-4 w-4 shrink-0 text-pi-text-muted" aria-hidden />}
            {collapsed && (
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <span className={cn("truncate text-sm font-medium", disabled ? "text-pi-text-muted" : "text-pi-text")}>{name}</span>
                <span className="truncate text-xs text-pi-text-muted" data-testid="job-summary">
                  {summary?.when}
                  {summary?.next ? ` · ${summary.next}` : ""}
                </span>
              </span>
            )}
          </button>
          {!collapsed && (
            <TypingInput aria-label="Job name" className="h-9 min-w-0 flex-1 font-medium" value={name} onValueChange={(v) => onName(index, v)} onBlur={(e) => onNameBlur(index, e.currentTarget.value)} placeholder="Job name" />
          )}
          <label className="flex shrink-0 items-center gap-1.5 text-xs text-pi-text-muted">
            <input type="checkbox" checked={!disabled} onChange={onToggle} className="h-4 w-4 accent-pi-accent" />
            Enabled
          </label>
          {!collapsed && <RowActions index={index} last={index === rows.length - 1} onMove={onMove} onDuplicate={onDuplicate} onDelete={onDelete} />}
        </div>
        {description && <div className={collapsed ? "pl-6" : ""}>{description}</div>}
        {!collapsed && (
          <>
            <WhenBuilder value={schedule} onChange={onSchedule} timeZone={tz} usedMinutes={others} />
            <CommandComposer command={parts.command} onChange={onCommand} name={name} scripts={scripts} disabled={false} />
            <CopyToNode rowId={row.id} index={index} target={target} setTarget={setTarget} copyTargets={copyTargets} onCopy={onCopy} />
          </>
        )}
      </article>
    );
  }
  return (
    <article className="space-y-2 rounded-xl border border-pi-border bg-pi-card p-3" data-testid="job-row">
      <div className="flex flex-wrap items-center gap-2">
        <TypingInput aria-label="Job name" className="h-9 min-w-0 flex-1 font-medium" value={name} onValueChange={(v) => onName(index, v)} onBlur={(e) => onNameBlur(index, e.currentTarget.value)} placeholder="Job name" />
        <label className="flex items-center gap-1.5 text-xs text-pi-text-muted">
          <input type="checkbox" checked={!disabled} onChange={onToggle} className="h-4 w-4 accent-pi-accent" />
          Enabled
        </label>
        <RowActions index={index} last={index === rows.length - 1} onMove={onMove} onDuplicate={onDuplicate} onDelete={onDelete} />
      </div>
      <WhenBuilder value={parts.schedule.replace(/^#\s*/, "")} onChange={onSchedule} timeZone={tz} usedMinutes={others} />
      <CommandComposer command={parts.command} onChange={onCommand} name={name} scripts={scripts} disabled={false} />
      <CopyToNode rowId={row.id} index={index} target={target} setTarget={setTarget} copyTargets={copyTargets} onCopy={onCopy} />
    </article>
  );
}

function CopyToNode({ rowId, index, target, setTarget, copyTargets, onCopy }: { rowId: number; index: number; target: string; setTarget: (v: string) => void; copyTargets: { id: string; label: string; owner: Owner }[]; onCopy: (i: number, host: string, owner: Owner) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-t border-pi-border pt-2">
      <label className="text-xs text-pi-text-muted" htmlFor={`copy-target-${rowId}`}>
        Copy this job to a node's draft
      </label>
      <select id={`copy-target-${rowId}`} className={cn(selectCls, "h-8 w-44 text-xs")} value={target} onChange={(e) => setTarget(e.target.value)} data-testid="copy-target">
        <option value="">— node/owner —</option>
        {copyTargets.map((t) => (
          <option key={`${t.id}/${t.owner}`} value={`${t.id}/${t.owner}`}>
            {t.label} · {t.owner}
          </option>
        ))}
      </select>
      <Button variant="outline" size="sm" disabled={!target} onClick={() => { const [h, o] = target.split("/") as [string, Owner]; onCopy(index, h, o); }}>
        <Copy className="h-4 w-4" aria-hidden /> Copy
      </Button>
    </div>
  );
}
