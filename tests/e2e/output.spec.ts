// The Builder's output (4.0 B3): the install snippet runs against the FAKE
// crontab only (PATH puts tests/fakes/crontab first, HOME is a scratch dir —
// never the real home, never a real crontab), refuses on a base-hash
// mismatch, installs nothing without y, and the verify loop shows Installed
// ✓ and closes the draft when the node's next snapshot matches. Locked
// [REDACTED] rows block full-file output and say which row and why.
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { CRONTAB, crontab, expect, test } from "./helpers";

const E2E = path.resolve(import.meta.dirname, "..", "..", ".e2e");
const SNIPPET_HOME = path.join(E2E, "snippet-home");

/** Paste the snippet into a real interactive bash on a pseudo-terminal
 * (tests/setup/paste-in-tty.py — the way the operator uses it) with the fake
 * crontab and a scratch HOME, and answer its prompt. `status` is the
 * snippet's exit status ("dead" if the operator's shell did not survive). */
function runSnippet(snippet: string, answer: string) {
  fs.mkdirSync(SNIPPET_HOME, { recursive: true });
  const file = path.join(SNIPPET_HOME, "install-snippet.txt");
  fs.writeFileSync(file, snippet);
  const r = spawnSync("python3", [path.resolve(import.meta.dirname, "..", "setup", "paste-in-tty.py"), "bash", file, answer], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${path.join(E2E, "fake-bin")}:${process.env.PATH ?? ""}`,
      FAKE_CRONTAB_FILE: CRONTAB,
      HOME: SNIPPET_HOME,
    },
  });
  return { stdout: r.stdout, status: /STATUS=(\d+|dead)\s*$/.exec(r.stdout)?.[1] };
}

const snippetOf = (page: import("@playwright/test").Page) =>
  page.getByTestId("install-snippet").textContent().then((t) => {
    expect(t, "the snippet panel must be open").toBeTruthy();
    return t!;
  });

async function editTheBackupJob(page: import("@playwright/test").Page) {
  // the hub's crontab (fixtures/crontab.curated): "4 7 * * * /home/user/bin/pg-backup …"
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill("30");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
}

test.beforeEach(async ({ page }) => {
  fs.rmSync(SNIPPET_HOME, { recursive: true, force: true });
  fs.mkdirSync(SNIPPET_HOME, { recursive: true });
  // these tests drive the flat row editor: the "All lines" view (4.0.2;
  // the grouped Jobs view has its own spec, jobs-view.spec.ts)
  await page.addInitScript(() => localStorage.setItem("pitasker:tasks-view", "lines"));
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  // the hub caches snapshots for 60 s server-side and other tests in this
  // worker change the fake crontab: force a re-collect so the rows and the
  // base hash are the live file's (the stale-banner test's pattern)
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
});

test("build → snippet → install against the fake crontab → the next snapshot shows Installed ✓ and closes the draft", async ({ page }) => {
  await editTheBackupJob(page);
  await page.getByTestId("install-snippet-toggle").click();
  const snippet = await snippetOf(page);

  // the snippet is shellcheck-clean (the repo gate level)
  const file = path.join(SNIPPET_HOME, "shellcheck.sh");
  fs.writeFileSync(file, snippet);
  const sc = spawnSync("shellcheck", ["-S", "warning", "--shell=sh", file], { encoding: "utf8" });
  expect(sc.status).toBe(0);

  // y installs: backup, install, new hash
  const r = runSnippet(snippet, "y");
  expect(r.status, r.stdout).toBe("0");
  expect(r.stdout).toContain("Backup:");
  expect(r.stdout).toContain("Installed. The new crontab hash is:");
  expect(crontab()).toContain("30 7 * * *");
  const backups = fs.readdirSync(path.join(SNIPPET_HOME, "backups"));
  expect(backups.filter((b) => /^crontab-\d{4}\d{2}\d{2}-\d{4}\d{2}\.bak$/.test(b)).length).toBe(1);
  // the backup holds the pre-install live file
  expect(fs.readFileSync(path.join(SNIPPET_HOME, "backups", backups.find((b) => b.endsWith(".bak"))!), "utf8")).toContain("4 7 * * *");

  // the verify loop: force the hub to re-collect, reload → Installed ✓
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("verify-status")).toContainText("Installed ✓", { timeout: 15_000 });
  await expect(page.getByTestId("verify-status")).toContainText("The draft is closed");
  // the draft is really gone: no discard, no waiting banner
  await expect(page.getByTestId("discard-draft")).toHaveCount(0);
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("after one install, the next edit waits for ITS install, and its snippet installs (B3 review r1 #1)", async ({ page }) => {
  await editTheBackupJob(page);
  await page.getByTestId("install-snippet-toggle").click();
  expect(runSnippet(await snippetOf(page), "y").status).toBe("0");
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("verify-status")).toContainText("Installed ✓", { timeout: 15_000 });

  // a second edit on the same page: no stale "Installed ✓", it waits
  const job = page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill("45");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
  await expect(page.getByTestId("verify-status")).toContainText("Waiting for install");
  await expect(page.getByTestId("verify-status")).not.toContainText("Installed ✓");
  // its snippet is built against the NEW live hash: it installs, not refuses
  if (!(await page.getByTestId("install-snippet").isVisible())) await page.getByTestId("install-snippet-toggle").click();
  const second = runSnippet(await snippetOf(page), "y");
  expect(second.status, second.stdout).toBe("0");
  expect(crontab()).toContain("45 7 * * *");
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("verify-status")).toContainText("Installed ✓", { timeout: 15_000 });
  await expect(page.getByTestId("discard-draft")).toHaveCount(0);
});

test("a New blank crontab's snippet still checks the node's live hash (B3 review r1 #2)", async ({ page }) => {
  await page.getByTestId("new-blank").click();
  await page.getByTestId("add-job").click();
  await page.getByTestId("install-snippet-toggle").click();
  const snippet = await snippetOf(page);
  const live = crontab();
  expect(snippet).toContain(`base_hash='${createHash("sha256").update(live).digest("hex")}'`);
  // the node changes after the blank was started: the paste refuses
  fs.writeFileSync(CRONTAB, `${live}# changed out of band\n`);
  const r = runSnippet(snippet, "y");
  expect(r.status, r.stdout).toBe("1");
  expect(r.stdout).toContain("REFUSING to install");
});

test("the snippet refuses on a base-hash mismatch and installs nothing (even with y)", async ({ page }) => {
  await editTheBackupJob(page);
  const before = crontab();
  // the live crontab changes out of band after the draft was loaded
  fs.writeFileSync(CRONTAB, before.replace("4 7 * * *", "5 7 * * *"));
  await page.getByTestId("install-snippet-toggle").click();
  const snippet = await snippetOf(page);
  const r = runSnippet(snippet, "y");
  expect(r.status, r.stdout).toBe("1");
  expect(r.stdout).toContain("REFUSING to install: the live crontab is not the one this was built from.");
  // the live file is untouched (still the out-of-band version, never the draft)
  expect(crontab()).toContain("5 7 * * *");
  expect(crontab()).not.toContain("30 7 * * *");
});

test("answering n (or anything but y) installs nothing; the backup stays", async ({ page }) => {
  await editTheBackupJob(page);
  const before = crontab();
  await page.getByTestId("install-snippet-toggle").click();
  const snippet = await snippetOf(page);
  const r = runSnippet(snippet, "n");
  expect(r.status, r.stdout).toBe("0");
  expect(r.stdout).toContain("Not installed.");
  expect(crontab()).toBe(before);
  const backups = fs.readdirSync(path.join(SNIPPET_HOME, "backups"));
  expect(backups.length).toBe(1); // the backup was made; nothing else happened
});

test("Download gives <node>-<owner>-crontab-<YYYYMMDD-HHMM>.txt with the header comment and the exact rows", async ({ page }) => {
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("download-crontab").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^local-zk-crontab-\d{8}-\d{4}\.txt$/);
  const file = await download.path();
  const text = fs.readFileSync(file, "utf8");
  // the header comment holds the generated-at time and the base hash
  expect(text).toMatch(/^# Generated by PiTasker at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z - base hash: [0-9a-f]{64}\n/);
  // and after it: the live file, byte for byte (rows' text, not the render)
  expect(text.slice(text.indexOf("\n") + 1)).toBe(crontab());
});

test("installing the DOWNLOADED file (header comment and all) also shows Installed ✓ and closes the draft", async ({ page }) => {
  await editTheBackupJob(page);
  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("download-crontab").click();
  const file = await (await downloadPromise).path();
  // the operator installs the file by hand: `crontab <file>` (the fake)
  const r = spawnSync(path.join(E2E, "fake-bin", "crontab"), [file], { encoding: "utf8", env: { ...process.env, FAKE_CRONTAB_FILE: CRONTAB } });
  expect(r.status, r.stderr).toBe(0);
  expect(crontab()).toMatch(/^# Generated by PiTasker at /);
  expect(crontab()).toContain("30 7 * * *");
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("verify-status")).toContainText("Installed ✓", { timeout: 15_000 });
  await expect(page.getByTestId("discard-draft")).toHaveCount(0);
});

test("a changes-only install on a locked node verifies as \"Installed ✓ (redacted lines unchecked)\" (B3 review r3 #2)", async ({ page }) => {
  test.setTimeout(120_000);
  const betaCrontab = path.join(E2E, "fleet", "beta", "fleet", "crontab");
  const original = fs.readFileSync(betaCrontab, "utf8");
  try {
    await page.goto("/tasks?host=beta");
    await expect(page.getByTestId("builder")).toBeVisible();
    await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
    await page.reload();
    const job = page.locator('[data-testid="job-row"]', { hasText: "*/10" }).first();
    await job.locator('[data-mode="advanced"]').click();
    await job.getByTestId("cron-expr").fill("*/20 * * * *");
    await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
    await expect(page.getByTestId("verify-status")).toContainText("Waiting for install");
    // the operator applies the changes-only edit by hand on the node: the
    // real secret stays, so only the redacted text can match
    expect(original).toContain("*/10 * * * *");
    fs.writeFileSync(betaCrontab, original.replace("*/10 * * * *", "*/20 * * * *"));
    // the agent caches its snapshot for 30 s (server/agent/index.ts)
    await expect(async () => {
      await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
      await page.reload();
      await expect(page.getByTestId("verify-status")).toHaveAttribute("data-result", "redacted-unchecked", { timeout: 3_000 });
      await expect(page.getByTestId("verify-status")).toContainText("Installed ✓ (redacted lines unchecked)");
    }).toPass({ timeout: 60_000, intervals: [5_000] });
    await expect(page.getByTestId("verify-status")).toContainText("not the placeholder");
  } finally {
    fs.writeFileSync(betaCrontab, original);
    // wait until the hub sees beta's original file again (the agent's 30 s
    // cache), so the tests after this one start from the fixture
    await expect(async () => {
      const lines = await page.evaluate(async () => {
        const r = await fetch("/api/fleet/beta?refresh=1", { credentials: "same-origin" });
        const h = await r.json();
        const src = h?.snapshot?.sources?.find((x: { kind: string; owner?: string }) => x.kind === "crontab" && x.owner === "zk");
        return (src?.lines ?? []).map((l: { text: string }) => l.text).join("\n");
      });
      expect(lines).toContain("*/10 * * * *");
    }).toPass({ timeout: 60_000, intervals: [5_000] });
  }
});

test("a node that holds the literal [REDACTED] placeholder is reported as broken, never ✓ (B4 review r1 #2)", async ({ page }) => {
  test.setTimeout(120_000);
  const betaCrontab = path.join(E2E, "fleet", "beta", "fleet", "crontab");
  const original = fs.readFileSync(betaCrontab, "utf8");
  try {
    await page.goto("/tasks?host=beta");
    await expect(page.getByTestId("builder")).toBeVisible();
    await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
    await page.reload();
    const job = page.locator('[data-testid="job-row"]', { hasText: "*/10" }).first();
    await job.locator('[data-mode="advanced"]').click();
    await job.getByTestId("cron-expr").fill("*/20 * * * *");
    await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
    // the operator pastes the draft AS SHOWN — placeholder included — so the
    // node's REAL file is byte for byte the generated text
    const draft = await page.evaluate(async () => (await (await fetch("/api/drafts/beta/zk", { credentials: "same-origin" })).json()) as { doc: { lines: { text: string }[]; trailingNewline: boolean } });
    const generated = draft.doc.lines.map((l) => l.text).join("\n") + (draft.doc.trailingNewline ? "\n" : "");
    expect(generated).toContain("[REDACTED]");
    fs.writeFileSync(betaCrontab, generated);
    await expect(async () => {
      await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
      await page.reload();
      await expect(page.getByTestId("verify-status")).toContainText("Installed", { timeout: 3_000 });
    }).toPass({ timeout: 60_000, intervals: [5_000] });
    // what the page says once the install is seen: broken, never a ✓
    await expect(page.getByTestId("verify-status")).not.toContainText("✓");
    await expect(page.getByTestId("verify-status")).toContainText("Installed, but broken");
    await expect(page.getByTestId("verify-status")).toHaveAttribute("data-result", "placeholder");
  } finally {
    fs.writeFileSync(betaCrontab, original);
    await expect(async () => {
      const lines = await page.evaluate(async () => {
        const r = await fetch("/api/fleet/beta?refresh=1", { credentials: "same-origin" });
        const h = await r.json();
        const src = h?.snapshot?.sources?.find((x: { kind: string; owner?: string }) => x.kind === "crontab" && x.owner === "zk");
        return (src?.lines ?? []).map((l: { text: string }) => l.text).join("\n");
      });
      expect(lines).toContain("*/10 * * * *");
    }).toPass({ timeout: 60_000, intervals: [5_000] });
  }
});

test("a locked [REDACTED] row disables the full-file output, says which row and why; changes only still works", async ({ page }) => {
  await page.goto("/tasks?host=beta");
  await expect(page.getByTestId("builder")).toBeVisible();
  // beta's snapshot redacts a secret in its healthcheck line → a locked row
  await expect(page.locator('[data-testid="job-row"]').filter({ hasText: "[REDACTED]" })).toHaveCount(1);
  const banner = page.getByTestId("output-locked");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/row \d+ holds/);
  await expect(banner).toContainText("[REDACTED]");
  // off because of the lock, not because the node runs an old agent
  await expect(page.getByTestId("output-legacy")).toHaveCount(0);
  // full-file output refused: download, copy, install snippet
  await expect(page.getByTestId("download-crontab")).toBeDisabled();
  await expect(page.getByTestId("copy-text")).toBeDisabled();
  await expect(page.getByTestId("install-snippet-toggle")).toBeDisabled();
  // changes only is the way out for such a node
  await expect(page.getByTestId("changes-only-toggle")).toBeEnabled();

  // an edit produces a readable changes-only list against the live file
  const job = page.locator('[data-testid="job-row"]', { hasText: "*/10" }).first();
  await job.locator('[data-mode="advanced"]').click(); // a no-op when already Advanced
  await job.getByTestId("cron-expr").fill("*/20 * * * *");
  await page.getByTestId("changes-only-toggle").click();
  const list = page.getByTestId("changes-only");
  await expect(list).toBeVisible();
  await expect(list).toContainText("Changes vs the live crontab");
  await expect(list).toContainText(/REPLACE line \d+:/);
  await expect(list).toContainText("*/20 * * * *");
  // no added line holds [REDACTED] yet: no warning
  await expect(page.getByTestId("changes-redacted-add")).toHaveCount(0);

  // a locked row is never duplicated (the copy would carry the placeholder)
  const locked = page.locator('[data-testid="job-row"]').filter({ hasText: "[REDACTED]" });
  await locked.getByRole("button", { name: "Duplicate" }).click();
  await expect(page.getByText("This row is locked").first()).toBeVisible();
  await expect(page.locator('[data-testid="job-row"]').filter({ hasText: "[REDACTED]" })).toHaveCount(1);
  // moving it (the last row) up past the two untouched jobs makes the list
  // delete + ADD it — the diff keeps the two rows it passed, not the one
  // moved: the add is flagged (B3 review r2 #2)
  const lockedRow = () => page.locator('[data-testid="job-row"]').filter({ hasText: "[REDACTED]" });
  await expect(lockedRow().getByRole("button", { name: "Move down" })).toBeDisabled();
  for (let n = 0; n < 3; n++) await lockedRow().getByRole("button", { name: "Move up" }).click();
  await expect(page.getByTestId("changes-redacted-add")).toBeVisible();
  await expect(list).toContainText("! holds [REDACTED]: type the real value on the node");
});
