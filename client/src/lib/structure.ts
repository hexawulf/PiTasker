// The Builder's "Jobs" view (4.0.2): how the rows are GROUPED on screen —
// a collapsed file header, "# ── X ──" sections, and the comment lines that
// describe the job below them. Presentation only: this maps row INDICES to
// places on the page and never changes, adds, drops or reorders a row, so
// serialize(doc) and the byte-exact round trip are untouched. Every row index
// appears exactly once in the result (tests/unit/structure.test.ts).
import type { BuilderRow } from "@/lib/builder";

export type LineStyle = "env" | "comment" | "divider" | "blank";

/** A job and the rows shown inside its card: the description comment(s)
 * directly above it, and the `# name:` comment (edited as the job's name). */
export type JobItem = { type: "job"; index: number; desc: number[]; nameRow: number | null };
export type LineItem = { type: "line"; index: number; style: LineStyle };
export type Item = JobItem | LineItem;

/** heading = the row index of the `# ── X ──` comment (null: rows before the first heading). */
export type Section = { heading: number | null; title: string; items: Item[]; jobs: number };

export type Structure = {
  /** The leading comment/blank rows before the first section or job. */
  header: number[];
  headerSummary: { title: string | null; audited: string | null };
  sections: Section[];
  jobCount: number;
  headingCount: number;
};

const body = (text: string) => text.replace(/\r$/, "");

/** `#` followed only by =, -, ─, — (and spaces): a visual rule. */
export const isDivider = (text: string) => /^#\s*[=\-─—]+\s*$/.test(body(text)) && /[=\-─—]{3,}/.test(text);

/** `# ── Title ──` (the plan's regex), and the title has more than rule characters. */
const HEADING_RE = /^#\s*[─—-]{2,}\s*(.+?)\s*[─—-]*$/;
export function headingTitle(text: string): string | null {
  if (isDivider(text)) return null;
  const m = HEADING_RE.exec(body(text));
  return m && /[^─—\-=\s]/.test(m[1]) ? m[1].trim() : null;
}

const isNameComment = (text: string) => /^#\s*name:\s*/i.test(body(text));

// "other": a line the collector calls a comment but that has no `#` (cron
// can't parse it): always its own row, never a description or header line.
type Cls = "job" | "env" | "blank" | "divider" | "heading" | "comment" | "other";
function classify(row: BuilderRow): Cls {
  if (row.kind === "job") return "job";
  if (row.kind === "env") return "env";
  if (row.kind === "blank") return "blank";
  if (!/^\s*#/.test(row.text)) return "other";
  if (isDivider(row.text)) return "divider";
  if (headingTitle(row.text) !== null) return "heading";
  return "comment";
}

const commentText = (text: string) => body(text).replace(/^#\s?/, "").trim();

export function structureOf(rows: BuilderRow[]): Structure {
  const cls = rows.map(classify);
  const n = rows.length;

  // the header: the leading comment/divider/blank run …
  let headerEnd = 0;
  while (headerEnd < n && (cls[headerEnd] === "comment" || cls[headerEnd] === "divider" || cls[headerEnd] === "blank")) headerEnd++;
  // … minus the comments that sit directly on the first job (its description)
  if (headerEnd < n && cls[headerEnd] === "job") while (headerEnd > 0 && cls[headerEnd - 1] === "comment") headerEnd--;
  const header = Array.from({ length: headerEnd }, (_, i) => i);

  // each job's description: the contiguous plain comments directly above it
  const owner = new Map<number, number>(); // comment row → the job it describes
  for (let i = headerEnd; i < n; i++) {
    if (cls[i] !== "job") continue;
    for (let j = i - 1; j >= headerEnd && cls[j] === "comment" && !owner.has(j); j--) owner.set(j, i);
  }

  const sections: Section[] = [];
  let cur: Section = { heading: null, title: "", items: [], jobs: 0 };
  let headingCount = 0;
  let jobCount = 0;
  for (let i = headerEnd; i < n; i++) {
    if (owner.has(i)) continue; // rendered inside its job's card
    const c = cls[i];
    if (c === "heading") {
      if (cur.heading !== null || cur.items.length) sections.push(cur);
      cur = { heading: i, title: headingTitle(rows[i].text)!, items: [], jobs: 0 };
      headingCount++;
    } else if (c === "job") {
      const above: number[] = [];
      for (let j = i - 1; owner.get(j) === i; j--) above.unshift(j);
      const nameRow = above.length && isNameComment(rows[above[above.length - 1]].text) ? above[above.length - 1] : null;
      cur.items.push({ type: "job", index: i, desc: nameRow === null ? above : above.slice(0, -1), nameRow });
      cur.jobs++;
      jobCount++;
    } else {
      cur.items.push({ type: "line", index: i, style: c === "other" ? "comment" : c });
    }
  }
  if (cur.heading !== null || cur.items.length) sections.push(cur);

  // the header's one-line summary: the first real comment, and an Audit(ed): value
  let title: string | null = null;
  let audited: string | null = null;
  for (const i of header) {
    if (cls[i] !== "comment") continue;
    const t = commentText(rows[i].text);
    const a = /^audit(?:ed)?\s*:\s*(.+)$/i.exec(t);
    if (a && audited === null) audited = a[1].trim();
    else if (!a && title === null && t) title = t;
  }
  return { header, headerSummary: { title, audited }, sections, jobCount, headingCount };
}

/** Every row index the structure places, in page order (header, then each
 * section: heading, then items — a job after its description and name rows). */
export function placedIndices(s: Structure): number[] {
  const out = [...s.header];
  for (const sec of s.sections) {
    if (sec.heading !== null) out.push(sec.heading);
    for (const it of sec.items) {
      if (it.type === "job") out.push(...it.desc, ...(it.nameRow === null ? [] : [it.nameRow]), it.index);
      else out.push(it.index);
    }
  }
  return out;
}

/** "zk@node · 12 jobs in 3 sections · comments and blank lines are preserved exactly" */
export function contextLine(owner: string, node: string, s: Structure): string {
  const jobs = `${s.jobCount} ${s.jobCount === 1 ? "job" : "jobs"}`;
  const where = s.headingCount ? ` in ${s.headingCount} ${s.headingCount === 1 ? "section" : "sections"}` : "";
  return `${owner}@${node} · ${jobs}${where} · comments and blank lines are preserved exactly`;
}
