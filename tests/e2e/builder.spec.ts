// The Crontab Builder (Tasks, 4.0 B2) against the hub's fake crontab
// (.e2e/crontab = tests/fixtures/crontab.curated) and the fixture fleet hosts.
// Nothing writes anything: the only server-side effect is the Builder's own
// draft (PUT /api/drafts), which never leaves the hub.
import AxeBuilder from "@axe-core/playwright";
import crypto from "crypto";
import fs from "fs";
import { crontab, CRONTAB, CURATED, expect, expectNoHorizontalScroll, test, toastText } from "./helpers";

const LIVE = crontab();

test.beforeEach(async ({ page }) => {
  // these tests drive the flat row editor: the "All lines" view (4.0.2;
  // the grouped Jobs view has its own spec, jobs-view.spec.ts)
  await page.addInitScript(() => localStorage.setItem("pitasker:tasks-view", "lines"));
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
});

/** The hub caches snapshots for 60 s server-side: earlier tests in this file
 * change the fake crontab out of band, so tests that need the live rows as
 * the fixture has them force a re-collect first (the stale-banner test's
 * pattern). */
async function forceFreshSnapshot(page: import("@playwright/test").Page) {
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
}

test("loads the hub crontab as rows; an untouched file round-trips byte for byte", async ({ page }) => {
  await expect(page.getByTestId("builder-preview")).toContainText("SHELL=/bin/bash");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  // the generated text is the live file, byte for byte (blank rows render nbsp)
  expect(await previewText(page)).toBe(LIVE.trim());
  // every job is a card, env lines are rows
  expect(await page.getByTestId("job-row").count()).toBeGreaterThanOrEqual(6);
  await expect(page.getByTestId("env-row").first()).toBeVisible();
});

test("edit a schedule in the When builder, see the diff; revert and it is identical again", async ({ page }) => {
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await expect(job).toBeVisible();
  // "4 7 * * *" opens as Daily: minute and hour inputs, plus the cron string
  await expect(job.getByTestId("when-builder")).toContainText("4 7 * * *");
  await expect(job.locator('[data-mode="daily"]')).toHaveAttribute("aria-pressed", "true");

  await job.getByLabel("Minute").first().fill("15");
  // the schedule moved: re-find the card by its new cron string
  const job15 = page.locator('[data-testid="job-row"]', { hasText: "15 7 * * *" }).first();
  await expect(job15.getByTestId("when-preview")).toContainText("15 7 * * *");
  // the diff shows the one changed line
  await expect(page.getByTestId("diff")).toContainText("added: 15 7 * * *");
  await expect(page.getByTestId("diff")).toContainText("removed: 4 7 * * *");
  await expect(page.getByTestId("diff-identical")).toHaveCount(0);

  // revert: byte-identical again (the B2 done-when)
  await job15.getByLabel("Minute").first().fill("4");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  expect(await previewText(page)).toBe(LIVE.trim());
});

test("draft autosaves and survives a reload; discarding goes back to the live file", async ({ page }) => {
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill("30");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });

  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
  const job2 = page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" }).first();
  // the draft is what loads now, and the diff still shows it against the live file
  await expect(job2.getByTestId("when-builder")).toContainText("30 7 * * *");
  await expect(page.getByTestId("diff")).toContainText("added: 30 7 * * *");
  await expect(page.getByTestId("discard-draft")).toBeVisible();

  await page.getByTestId("discard-draft").click();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  const job3 = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await expect(job3.getByTestId("when-builder")).toContainText("4 7 * * *");
});

test("a disabled job edits without corrupting its line; the toggle restores the marker", async ({ page }) => {
  // "#0 4 * * 0 <script>" in the fixture: disabled, no space after the #
  const job = page.locator('[data-testid="job-row"]', { hasText: "0 4 * * 0" }).first();
  await expect(job).toBeVisible();
  // edit the schedule while disabled: the line keeps its single "#" and parses
  // (the weekly chip is already active: clicking it is a no-op, not a rewrite)
  await job.locator('[data-mode="weekly"]').click();
  await job.getByLabel("Hour").first().fill("5");
  const job5 = page.locator('[data-testid="job-row"]', { hasText: "0 5 * * 0" }).first();
  await expect(job5.getByTestId("when-preview")).toContainText("0 5 * * 0");
  await expect(page.getByTestId("diff")).toContainText("added: #0 5 * * 0");
  // and back: byte-identical again
  await job5.getByLabel("Hour").first().fill("4");
  await expect(page.getByTestId("diff-identical")).toBeVisible();

  // enable (check), then disable again: the original "#" marker (no space) comes back
  const job4 = page.locator('[data-testid="job-row"]', { hasText: "0 4 * * 0" }).first();
  await job4.getByLabel("Enabled").check();
  await expect(page.getByTestId("diff")).toContainText("added: 0 4 * * 0");
  await expect(page.getByTestId("diff")).toContainText("removed: #0 4 * * 0");
  await job4.getByLabel("Enabled").uncheck();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("adding a job gives an editable card (one row = one line)", async ({ page }) => {
  await page.getByTestId("add-job").click();
  const job = page.locator('[data-testid="job-row"]', { hasText: "0 0 * * *" }).first();
  await expect(job).toBeVisible();
  await expect(job.getByTestId("when-preview")).toContainText("0 0 * * *");
  await job.getByLabel("Minute").first().fill("30");
  await expect(job.getByTestId("when-preview")).toContainText("30 0 * * *");
  // the new job is two rows: its # name: comment and the line itself
  await expect(page.getByTestId("diff")).toContainText("added: # name: new job");
  await expect(page.getByTestId("diff")).toContainText("added: 30 0 * * * /bin/true");
});

test("a revert after the first autosave is saved too: reload shows the live file (B2 r3 M1)", async ({ page }) => {
  // no draft yet: the first autosave creates it
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill("30");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
  // the draft exists now, in this session: Discard is offered without a reload
  await expect(page.getByTestId("discard-draft")).toBeVisible();

  // undo the edit: the pristine doc must still be saved over the draft
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/api/drafts/") && r.ok());
  const job30 = page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" }).first();
  await job30.getByLabel("Minute").first().fill("4");
  await saved;
  await expect(page.getByTestId("diff-identical")).toBeVisible();

  // reload: the saved draft is the live file again, not the undone edit
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  expect(await previewText(page)).toBe(LIVE.trim());
  await page.getByTestId("discard-draft").click();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("copy to the open node and owner appends to this document (B2 r3 minor 2)", async ({ page }) => {
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByTestId("copy-target").selectOption("local/zk");
  await job.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(toastText(page, /Copied to the end of this draft/)).toBeVisible();
  // the copied line is in the open document (not lost to the next autosave)
  await expect(page.getByTestId("diff").locator(".diff-add")).toHaveCount(1);
  await expect(page.getByTestId("diff")).toContainText("added: 4 7 * * *");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("diff").locator(".diff-add")).toHaveCount(1);
  await page.getByTestId("discard-draft").click();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("an aligned line edits and reverts byte for byte in Advanced (B2 r4 M1)", async ({ page }) => {
  const job = diskWatch(page);
  const expr = job.getByTestId("cron-expr");
  await expect(expr).toBeVisible(); // "*/15  *  * * *" opens in Advanced
  await expr.fill("*/20 * * * *");
  await expect(page.getByTestId("diff")).toContainText("disk-watch");
  // the edited line keeps the fixture's alignment
  await expect(page.getByTestId("builder-preview")).toContainText("*/20  *  * * *");
  await job.getByTestId("cron-expr").fill("*/15 * * * *");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  expect(await previewText(page)).toBe(LIVE.trim());
});

test("a six-field schedule never reaches the line (B2 r4 M2)", async ({ page }) => {
  const job = diskWatch(page);
  await job.getByTestId("cron-expr").fill("*/15 * * * * *");
  await expect(job.getByTestId("cron-preview")).toContainText(/5 fields|five fields/);
  // nothing changed in the file: the sixth field did not slide into the command
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  expect(await previewText(page)).toBe(LIVE.trim());
  // a half-typed schedule keeps the card (no raw-line editor mid-typing)
  await job.getByTestId("cron-expr").fill("*/15 * *");
  await expect(job.getByTestId("cron-expr")).toHaveValue("*/15 * *");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("renaming a job and renaming it back leaves the file as it was (B2 r5 #1)", async ({ page }) => {
  const name = diskWatch(page).getByLabel("Job name");
  await name.fill("disk-watchx");
  await expect(page.getByTestId("diff")).toContainText("added: # name: disk-watchx");
  // the card's name input now sits below the inserted comment; same card, same input
  await page.locator('[data-testid="job-row"]:has(input[aria-label="Job name"][value="disk-watchx"])').getByLabel("Job name").fill("disk-watch");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  expect(await previewText(page)).toBe(LIVE.trim());
});

test("a free-text row takes the kind of its text (B2 r5 #4)", async ({ page }) => {
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  const row = page.getByTestId("comment-row").last();
  await row.getByLabel("comment line").fill("");
  // emptied: a blank row now (an empty comment would fail every autosave)
  await expect(page.getByTestId("blank-row").last()).toBeVisible();
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await page.getByTestId("comment-row").last().getByLabel("comment line").fill("0 5 * * * /bin/true");
  // a schedule typed into a comment becomes a job card, never a hidden live line
  await expect(page.locator('[data-testid="job-row"]', { hasText: "0 5 * * *" })).toHaveCount(1);
});

test("typing keeps spaces in arguments and job names, key by key (B2 r6 #1)", async ({ page }) => {
  const args = diskWatch(page).getByLabel("Arguments");
  await args.fill("");
  await args.pressSequentially("--quiet --date today");
  await expect(args).toHaveValue("--quiet --date today");
  await expect(page.getByTestId("builder-preview")).toContainText("disk-watch --quiet --date today");

  // pin the card: the locator by name stops matching once the name changes
  await diskWatch(page).evaluate((el) => el.setAttribute("data-e2e-card", "disk-watch"));
  const name = page.locator('[data-e2e-card="disk-watch"]').getByLabel("Job name");
  await name.fill("");
  await name.pressSequentially("Disk watch nightly");
  await expect(page.getByTestId("diff")).toContainText("added: # name: Disk watch nightly");
});

test("a new blank crontab starts empty; the live file stays untouched", async ({ page }) => {
  await page.getByTestId("new-blank").click();
  await expect(page.getByText("No rows")).toBeVisible();
  await expect(page.getByTestId("diff")).toBeVisible(); // everything is new
  await page.getByTestId("discard-draft").click();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("copy to a node's draft appends, never replaces", async ({ page }) => {
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByTestId("copy-target").selectOption("beta/zk");
  await job.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(toastText(page, /Copied to the draft of beta\/zk/)).toBeVisible();

  // the target's builder shows its own rows plus exactly one added line
  await page.goto("/tasks?host=beta");
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("diff").locator(".diff-add")).toHaveCount(1);
  await expect(page.getByTestId("diff").locator(".diff-del")).toHaveCount(0);
  await expect(page.getByTestId("diff")).toContainText("added: 4 7 * * *");
});

test("a draft keeps the hash it was loaded from; the stale banner survives autosaves", async ({ page }) => {
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill("30");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });

  // the crontab changes out of band: the live hash moves, the draft's does not
  fs.writeFileSync(CRONTAB, CURATED.replace("4 7 * * *", "5 7 * * *"));
  // force the hub to re-collect (its snapshot is cached for 60 s server-side)
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("draft-stale")).toBeVisible();

  // an edit autosaves against the hash the draft was LOADED from — the banner
  // must survive it (a save with the live hash would silently un-stale it)
  const edited = page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" }).first();
  await edited.getByLabel("Minute").first().fill("45");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
  await page.reload();
  await expect(page.getByTestId("draft-stale")).toBeVisible();
});

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

/** A draft (minute 4 → `minute`) whose node crontab then moved (4 → 5) out
 * of band: the stale banner shows. Returns the new live text. (A draft that
 * equals the new file never goes stale: the install check closes it.) */
async function makeStaleDraft(page: import("@playwright/test").Page, minute: string) {
  await forceFreshSnapshot(page);
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  await job.getByLabel("Minute").first().fill(minute);
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
  const live = CURATED.replace("4 7 * * *", "5 7 * * *");
  fs.writeFileSync(CRONTAB, live);
  await forceFreshSnapshot(page);
  await expect(page.getByTestId("draft-stale")).toBeVisible();
  return live;
}

async function snippetBase(page: import("@playwright/test").Page) {
  const toggle = page.getByTestId("install-snippet-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const text = (await page.getByTestId("install-snippet").textContent()) ?? "";
  return /base_hash='([^']*)'/.exec(text)?.[1];
}

test("stale banner: Load the live file asks first, then drops the draft", async ({ page }) => {
  await makeStaleDraft(page, "30");
  const banner = page.getByTestId("draft-stale");
  const dialog = page.getByTestId("confirm-dialog");

  // Cancel changes nothing
  await banner.getByRole("button", { name: "Load the live file" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("edits in this draft are lost");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(banner).toBeVisible();
  await expect(page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" })).toHaveCount(1);

  // Confirm: the live rows, no draft, no banner — also after a reload
  await banner.getByRole("button", { name: "Load the live file" }).click();
  await dialog.getByRole("button", { name: "Load the live file" }).click();
  await expect(page.getByTestId("draft-stale")).toHaveCount(0);
  await expect(page.getByTestId("discard-draft")).toHaveCount(0);
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  await expect(page.locator('[data-testid="job-row"]', { hasText: "5 7 * * *" })).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("draft-stale")).toHaveCount(0);
  await expect(page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" })).toHaveCount(0);
});

test("stale banner: Keep my edits moves the draft onto the live file", async ({ page }) => {
  const live = await makeStaleDraft(page, "30");
  // before: the snippet would refuse on the node (it expects the old file)
  expect(await snippetBase(page)).toBe(sha256(CURATED));

  await page.getByTestId("draft-stale").getByRole("button", { name: "Keep my edits" }).click();
  await expect(page.getByTestId("draft-stale")).toHaveCount(0);
  // the edit is kept, and the diff is against the NEW live file — it shows
  // that this draft replaces the out-of-band change
  await expect(page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" })).toHaveCount(1);
  await expect(page.getByTestId("diff")).toContainText("added: 30 7 * * *");
  await expect(page.getByTestId("diff")).toContainText("removed: 5 7 * * *");
  expect(await snippetBase(page)).toBe(sha256(live));

  // saved on the hub with the new base: a reload keeps both
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("draft-stale")).toHaveCount(0);
  await expect(page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" })).toHaveCount(1);
  expect(await snippetBase(page)).toBe(sha256(live));
});

test("clearing a job's name keeps the # name: line until blur; typing then does not garble (B2 r7 #2)", async ({ page }) => {
  diskWatch(page).evaluate((el) => el.setAttribute("data-e2e-card", "dw"));
  const name = () => page.locator('[data-e2e-card="dw"]').getByLabel("Job name");
  // cleared: the field is empty but the # name: line STAYS (the old behavior
  // deleted it at once and echoed the derived name back mid-typing)
  await name().fill("");
  await expect(name()).toHaveValue("");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  // typing a new name works, character by character
  await name().pressSequentially("Disk watch am");
  await expect(page.getByTestId("diff")).toContainText("added: # name: Disk watch am");

  // cleared again: the line keeps the name it had (no instant deletion, no garble)
  await name().fill("");
  await expect(name()).toHaveValue("");
  await expect(page.getByTestId("diff")).toContainText("added: # name: Disk watch am");
  // blur while empty: NOW the line goes away (the file is identical again)
  await name().press("Tab");
  await expect(page.getByTestId("diff")).toHaveCount(0);
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("a When builder number field can be cleared while typing; nothing is emitted until it parses (B2 r7 #3)", async ({ page }) => {
  await forceFreshSnapshot(page);
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  const minute = job.getByLabel("Minute").first();
  await minute.fill("");
  // the field stays empty and the file is untouched (nOr used to clamp back at once)
  await expect(minute).toHaveValue("");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
  await minute.pressSequentially("15");
  // the schedule moved: re-find the card by its new cron string (B2 lesson)
  const job15 = page.locator('[data-testid="job-row"]', { hasText: "15 7 * * *" }).first();
  await expect(job15.getByLabel("Minute").first()).toHaveValue("15");
  await expect(page.getByTestId("diff")).toContainText("added: 15 7 * * *");
  // a half-typed value commits nothing; blur restores the committed one
  await job15.getByLabel("Minute").first().fill("1x");
  await job15.getByLabel("Minute").first().press("Tab");
  await expect(job15.getByTestId("when-preview")).toContainText("15 7 * * *");
});

test("the copy-to-node list offers only hosts that have a crontab for that owner (B2 r7 #6)", async ({ page }) => {
  await forceFreshSnapshot(page);
  const job = page.locator('[data-testid="job-row"]', { hasText: "4 7 * * *" }).first();
  const select = job.getByTestId("copy-target");
  const options = await select.locator("option").evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  expect(options).toContain("local/zk"); // the open node × owner stays (append here)
  // beta has a zk crontab but no root crontab in its snapshot: beta/root is not offered
  expect(options).toContain("beta/zk");
  expect(options).not.toContain("beta/root");
});

test("Fleet's host section links into the Builder for that node", async ({ page }) => {
  await page.goto("/fleet");
  const beta = page.locator('[data-testid="host-section"][data-host="beta"]');
  await beta.getByTestId("edit-in-builder").first().click();
  await expect(page).toHaveURL(/\/tasks\?host=beta$/);
  await expect(page.getByTestId("builder")).toBeVisible();
  await expect(page.getByTestId("builder-preview")).toContainText("status-poll");
});

/** The preview's text as file lines again (blank rows hold a no-break space). */
async function previewText(page: import("@playwright/test").Page): Promise<string> {
  const lines = await page.getByTestId("builder-preview").locator("div").allInnerTexts();
  return lines
    .map((l) => l.replace(/\u00A0/g, ""))
    .join("\n")
    .trim();
}

/** The disk-watch card (aligned in the fixture). Not by text: every card's script picker lists disk-watch. */
function diskWatch(page: import("@playwright/test").Page) {
  return page.locator('[data-testid="job-row"]:has(input[aria-label="Job name"][value="disk-watch"])');
}

test("stale banner and its dialog: axe clean (light + dark), no scroll at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await makeStaleDraft(page, "30");
  await expectNoHorizontalScroll(page);
  await page.getByTestId("draft-stale-load").click();
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toBeVisible();
  await expectNoHorizontalScroll(page);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.classList.toggle("dark", t === "dark"), theme);
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const r = await new AxeBuilder({ page }).include('[data-testid="confirm-dialog"]').analyze();
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  // each button also hovered. axe reads colours as rendered: after a theme
  // switch or a hover, wait for the colour transitions to finish (CI once
  // measured a half-way colour, contrast 2.75, that never stays on screen)
  const settled = () => page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.classList.toggle("dark", t === "dark"), theme);
    for (const hovered of [null, "draft-stale-load", "draft-stale-keep"]) {
      if (hovered) await page.getByTestId(hovered).hover();
      else await page.mouse.move(0, 0);
      await settled();
      const r = await new AxeBuilder({ page }).include('[data-testid="draft-stale"]').analyze();
      expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical"), `${theme}, hovered: ${hovered}`).toEqual([]);
    }
  }
});

test("stale banner: a failed discard on the hub is reported, the draft stays", async ({ page }) => {
  await makeStaleDraft(page, "30");
  // the hub answers the DELETE with a 500 (only 404 means "already gone")
  await page.route("**/api/drafts/**", (route) => (route.request().method() === "DELETE" ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' }) : route.continue()));
  await page.getByTestId("draft-stale-load").click();
  await page.getByTestId("confirm-dialog").getByRole("button", { name: "Load the live file" }).click();
  await expect(toastText(page, "Could not discard the draft")).toBeVisible();
  // nothing pretended to succeed: the draft, its edit and the banner are still there
  await expect(page.getByTestId("draft-stale")).toBeVisible();
  await expect(page.locator('[data-testid="job-row"]', { hasText: "30 7 * * *" })).toHaveCount(1);
  await page.unroute("**/api/drafts/**");
  await page.reload();
  await expect(page.getByTestId("draft-stale")).toBeVisible();
});
