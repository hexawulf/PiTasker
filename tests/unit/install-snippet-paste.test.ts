// The install snippet as the operator uses it (4.0 B3): pasted into a REAL
// interactive shell on a pseudo-terminal (tests/setup/paste-in-tty.py), then
// answered at its y/N prompt. Runs against the FAKE crontab only
// (tests/fakes/crontab first on PATH, FAKE_CRONTAB_FILE in a temp dir) with
// a scratch HOME — never the real crontab, never the real home.
//
// What a pipe-fed `bash snippet.sh` cannot show, and these do:
// - the operator's shell survives every outcome (`set -eu` and `exit` end
//   the snippet's own sh, never the terminal);
// - the answer comes from the terminal, not from the next pasted line;
// - the installed file is byte-exact even for CRLF, tabs, `!`, `$`,
//   backticks and a file without a final newline (a tty turns CR into a
//   newline, so such text is carried base64-encoded).
import { execFileSync, spawnSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newRow, rowKindOf, type BuilderDoc, type RowKind } from "@/lib/builder";
import { installFileText, installSnippet, installSnippetScript, needsEncoding } from "@/lib/output";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const PASTE = path.join(ROOT, "tests", "setup", "paste-in-tty.py");
const FAKES = path.join(ROOT, "tests", "fakes");
const CURATED = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "crontab.curated"), "utf8");
const H = "ab".repeat(32); // a well-formed sha256 hex
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;

function docFromText(text: string): BuilderDoc {
  if (text === "") return { rows: [], trailingNewline: true };
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, -1) : text;
  return { rows: body.split("\n").map((t) => newRow(rowKindOf(t) as RowKind, t)), trailingNewline };
}

// what a real crontab can hold that a paste could break
const TRICKY = [
  "SHELL=/bin/bash",
  "# name: tricky",
  '0 * * * * [ ! -f /tmp/x ] && echo !hist "$HOME" `date +%F` # trailing comment',
  "5 4 * * *\tcmd\twith\ttabs\r",
  "PITASKER_CRONTAB_EOF1",
  "PITASKER_INSTALL_EOF1",
  "10 1 * * * no-final-newline",
].join("\n");

let dir = "";
let live = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pitasker-paste-"));
  fs.mkdirSync(path.join(dir, "home"));
  live = path.join(dir, "crontab");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Paste the snippet into `shell` and answer; returns the output and the
 * snippet's exit status ("dead" if the operator's shell did not survive). */
function paste(shell: "bash" | "zsh", snippet: string, answer: string) {
  const file = path.join(dir, "snippet.txt");
  fs.writeFileSync(file, snippet);
  // a `sudo` shim for the root snippet, in this test's temp dir only (never
  // in tests/fakes, which the e2e hub has on its PATH): it logs and runs
  const shim = path.join(dir, "shim");
  fs.mkdirSync(shim, { recursive: true });
  fs.writeFileSync(path.join(shim, "sudo"), '#!/bin/sh\necho "sudo $*" >> "$FAKE_SUDO_LOG"\nexec "$@"\n', { mode: 0o755 });
  const r = spawnSync("python3", [PASTE, shell, file, answer], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${shim}:${FAKES}:${process.env.PATH ?? ""}`,
      HOME: path.join(dir, "home"),
      FAKE_CRONTAB_FILE: live,
      FAKE_CRONTAB_LOG: path.join(dir, "crontab.log"),
      FAKE_SUDO_LOG: path.join(dir, "sudo.log"),
    },
  });
  const status = /STATUS=(\d+|dead)\s*$/.exec(r.stdout)?.[1];
  return { out: r.stdout, status };
}

const backups = () => (fs.existsSync(path.join(dir, "home", "backups")) ? fs.readdirSync(path.join(dir, "home", "backups")) : []);

describe("the snippet's sh script", () => {
  it("is shellcheck-clean POSIX sh at -S warning (both owners, both payload forms, with and without a base hash)", () => {
    for (const text of [CURATED, TRICKY]) {
      for (const owner of ["zk", "root"] as const) {
        for (const base of [H, ""]) {
          const file = path.join(dir, `s-${owner}.sh`);
          fs.writeFileSync(file, installSnippetScript(docFromText(text), "hub", owner, base));
          const r = spawnSync("shellcheck", ["-S", "warning", "--shell=sh", file], { encoding: "utf8" });
          expect(r.status, `${owner}/${base || "blank"}: ${r.stdout}${r.stderr}`).toBe(0);
        }
      }
    }
  });

  it("is ONE `sh <<'…'` command, so a paste can never run a line in the operator's shell", () => {
    const snippet = installSnippet(docFromText(CURATED), "hub", "zk", H);
    const lines = snippet.split("\n");
    expect(lines[0]).toBe("sh <<'PITASKER_INSTALL_EOF1'");
    expect(lines.at(-2)).toBe("PITASKER_INSTALL_EOF1");
    expect(lines.at(-1)).toBe("");
    // the delimiter line appears exactly once: nothing ends the block early
    expect(lines.filter((l) => l === "PITASKER_INSTALL_EOF1")).toHaveLength(1);
    expect(snippet).toContain("read -r answer </dev/tty");
  });

  it("carries text a paste would change (CR, other control characters) base64-encoded; plain text stays a readable heredoc", () => {
    expect(needsEncoding(CURATED)).toBe(false);
    expect(needsEncoding("a\tb\n")).toBe(false);
    expect(needsEncoding("a\r\n")).toBe(true);
    expect(needsEncoding("a\u001b[0m\n")).toBe(true);
    expect(installSnippet(docFromText(CURATED), "hub", "zk", H)).not.toContain("base64 -d");
    const tricky = installSnippet(docFromText(TRICKY), "hub", "zk", H);
    expect(tricky).toContain("base64 -d >\"$tmp\" <<'PITASKER_CRONTAB_EOF");
    // base64 lines can never equal a delimiter; a readable heredoc dodges
    // the text's own lines for both delimiters
    expect(tricky.split("\n")[0]).toBe("sh <<'PITASKER_INSTALL_EOF1'");
    const plain = installSnippet(docFromText(TRICKY.replace(/\r/g, "")), "hub", "zk", H);
    expect(plain.split("\n")[0]).toBe("sh <<'PITASKER_INSTALL_EOF2'");
    expect(plain).toContain("cat >\"$tmp\" <<'PITASKER_CRONTAB_EOF2'");
  });

  it("the base64 payload decodes to the exact install text", () => {
    const script = installSnippetScript(docFromText(TRICKY), "hub", "zk", H);
    const m = /base64 -d >"\$tmp" <<'(\w+)'\n([\s\S]*?)\n\1\n/.exec(script);
    expect(m).not.toBeNull();
    const decoded = execFileSync("base64", ["-d"], { input: `${m![2]}\n` });
    expect(decoded.equals(Buffer.from(installFileText(docFromText(TRICKY))))).toBe(true);
  });
});

// python3 (the pty driver) and bash are REQUIRED: without them these tests
// fail, never skip (B3 review r2 #3). zsh — the operator's usual shell — runs
// wherever it is installed; where it is not, its cases show up as SKIPPED in
// the report, never silently absent. CI installs zsh and sets
// PITASKER_REQUIRE_ZSH=1, so there a missing zsh fails instead of skipping.
describe("pasted into a real interactive shell", () => {
  it("has its tools: python3 (pty driver) and bash", () => {
    expect(has("python3"), "python3 is needed for the pty paste tests").toBe(true);
    expect(has("bash"), "bash is needed for the pty paste tests").toBe(true);
    if (process.env.PITASKER_REQUIRE_ZSH === "1") {
      expect(has("zsh"), "PITASKER_REQUIRE_ZSH=1 but zsh is not installed").toBe(true);
    }
  });
  for (const shell of ["bash", "zsh"] as const) {
    describe.skipIf(shell === "zsh" && !has("zsh"))(shell, () => {
      for (const [name, text] of [
        ["the curated fixture (heredoc)", CURATED],
        ["CRLF, tabs, !, $, backticks, delimiter-like lines, no final newline (base64)", TRICKY],
        // B3 review r3 #1: the READABLE heredoc form with the characters an
        // interactive shell could expand (no CR, so no base64)
        ["tabs, !, !!, !$, $, backticks, quotes, delimiter-like lines, no final newline (readable heredoc)", `${TRICKY.replace(/\r/g, "")} !! !$ "q" 'q'`],
      ] as const) {
        it(`y installs ${name} byte for byte; the new hash is printed; the shell survives`, () => {
          fs.writeFileSync(live, "0 1 * * * old-job\n");
          const doc = docFromText(text);
          const snippet = installSnippet(doc, "hub", "zk", sha("0 1 * * * old-job\n"));
          expect(snippet.includes("base64 -d"), "payload form").toBe(needsEncoding(installFileText(doc)));
          const r = paste(shell, snippet, "y");
          expect(r.status, r.out).toBe("0");
          const installed = fs.readFileSync(live);
          expect(installed.equals(Buffer.from(installFileText(doc))), r.out).toBe(true);
          // the verify loop's generated hash is what the node now hashes to
          expect(r.out).toContain(`Installed. The new crontab hash is:\n${sha(installFileText(doc))}`);
          expect(backups()).toHaveLength(1);
          expect(fs.readFileSync(path.join(dir, "home", "backups", backups()[0]), "utf8")).toBe("0 1 * * * old-job\n");
        });
      }

      it("n installs nothing, keeps the backup, and the shell survives", () => {
        fs.writeFileSync(live, "0 1 * * * old-job\n");
        const r = paste(shell, installSnippet(docFromText(CURATED), "hub", "zk", sha("0 1 * * * old-job\n")), "n");
        expect(r.status, r.out).toBe("0");
        expect(r.out).toContain("Not installed. The backup stays:");
        expect(fs.readFileSync(live, "utf8")).toBe("0 1 * * * old-job\n");
        expect(backups()).toHaveLength(1);
      });

      it("an empty base (blank build / no snapshot of the node) refuses over a NON-empty crontab (B3 review r2 #1)", () => {
        fs.writeFileSync(live, "0 1 * * * twenty-lines-of-root-jobs\n");
        const r = paste(shell, installSnippet(docFromText("0 5 * * * new-job\n"), "hub", "root", ""), "y");
        expect(r.status, r.out).toBe("1");
        expect(r.out).toContain("built for a node with no crontab: the live one is not empty");
        expect(fs.readFileSync(live, "utf8")).toBe("0 1 * * * twenty-lines-of-root-jobs\n");
        expect(backups()).toHaveLength(0);
      });

      it("an empty base installs where the node really has no crontab", () => {
        // no FAKE_CRONTAB_FILE yet: `crontab -l` says "no crontab for …"
        const doc = docFromText("0 5 * * * new-job\n");
        const r = paste(shell, installSnippet(doc, "hub", "zk", ""), "y");
        expect(r.status, r.out).toBe("0");
        expect(fs.readFileSync(live, "utf8")).toBe("0 5 * * * new-job\n");
      });

      it("a live crontab that cannot be read refuses (never treated as empty)", () => {
        fs.writeFileSync(live, "0 1 * * * old-job\n");
        fs.chmodSync(live, 0o000); // the fake's `cat` fails: an error other than "no crontab"
        try {
          const r = paste(shell, installSnippet(docFromText(CURATED), "hub", "zk", ""), "y");
          expect(r.status, r.out).toBe("1");
          expect(r.out).toContain("REFUSING to install: the live crontab could not be read:");
          expect(backups()).toHaveLength(0);
        } finally {
          fs.chmodSync(live, 0o644);
        }
        expect(fs.readFileSync(live, "utf8")).toBe("0 1 * * * old-job\n");
      });

      it("a malformed base hash refuses (fails closed)", () => {
        fs.writeFileSync(live, "");
        const r = paste(shell, installSnippet(docFromText(CURATED), "hub", "zk", "not-a-hash"), "y");
        expect(r.status, r.out).toBe("1");
        expect(fs.readFileSync(live, "utf8")).toBe("");
      });

      it("root: reads, backs up and installs through `sudo crontab -u root` (B3 review r1 #3)", () => {
        fs.writeFileSync(live, "0 1 * * * old-job\n");
        const doc = docFromText(CURATED);
        const r = paste(shell, installSnippet(doc, "hub", "root", sha("0 1 * * * old-job\n")), "y");
        expect(r.status, r.out).toBe("0");
        expect(fs.readFileSync(live).equals(Buffer.from(installFileText(doc)))).toBe(true);
        expect(r.out).toContain(`Installed. The new crontab hash is:\n${sha(installFileText(doc))}`);
        // every crontab call went through sudo, with -u root
        const sudo = fs.readFileSync(path.join(dir, "sudo.log"), "utf8").trim().split("\n");
        expect(sudo.every((l) => l.startsWith("sudo crontab -u root "))).toBe(true);
        expect(sudo).toContain("sudo crontab -u root -l");
        expect(sudo.some((l) => /^sudo crontab -u root \/\S+$/.test(l))).toBe(true); // the install: a file
        const calls = fs.readFileSync(path.join(dir, "crontab.log"), "utf8").trim().split("\n");
        expect(calls.every((l) => l.startsWith("crontab -u root "))).toBe(true);
        // the backup (written through `| cat`) holds the old root crontab
        expect(fs.readFileSync(path.join(dir, "home", "backups", backups()[0]), "utf8")).toBe("0 1 * * * old-job\n");
      });

      it("root: a base-hash mismatch refuses, installs nothing", () => {
        fs.writeFileSync(live, "0 1 * * * changed\n");
        const r = paste(shell, installSnippet(docFromText(CURATED), "hub", "root", sha("0 1 * * * old-job\n")), "y");
        expect(r.status, r.out).toBe("1");
        expect(fs.readFileSync(live, "utf8")).toBe("0 1 * * * changed\n");
      });

      it("a base-hash mismatch refuses before asking: nothing installed, no backup, exit 1, the shell survives", () => {
        fs.writeFileSync(live, "0 1 * * * changed-out-of-band\n");
        const r = paste(shell, installSnippet(docFromText(CURATED), "hub", "zk", sha("0 1 * * * old-job\n")), "y");
        expect(r.status, r.out).toBe("1");
        expect(r.out).toContain("REFUSING to install: the live crontab is not the one this was built from.");
        expect(r.out).not.toMatch(/^Install this crontab\?/m);
        expect(fs.readFileSync(live, "utf8")).toBe("0 1 * * * changed-out-of-band\n");
        expect(backups()).toHaveLength(0);
      });
    });
  }
});
