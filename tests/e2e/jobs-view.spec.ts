// The Builder's Jobs view (4.0.2) on the hub's fake crontab (crontab.curated:
// a banner header, env lines, "# ── X ──" sections, marker comments above a
// job, a disabled job). Presentation only: an unedited file is "identical",
// and an edit in the grouped view changes exactly the line it touches.
import { expect, test } from "./helpers";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  // the hub caches snapshots: re-collect so the rows are the fixture's
  await page.evaluate(() => fetch("/api/fleet?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("structured-rows")).toBeVisible();
});

// the line text of each changed diff row (not its +/− sign or screen-reader label)
const diffChanges = (page: Page) => page.getByTestId("diff").locator(".diff-add > span:last-child, .diff-del > span:last-child");

test("Jobs is the default: context line, collapsed header and jobs, file identical", async ({ page }) => {
  await expect(page.getByTestId("view-jobs")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("builder-context")).toHaveText(/^zk@.+ · \d+ jobs in 2 sections · comments and blank lines are preserved exactly$/);
  const header = page.getByTestId("file-header-toggle");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect(header).toContainText("File header");
  await expect(header).toContainText("hand-curated");
  // sections with job counts
  await expect(page.getByTestId("section-toggle")).toHaveText([/Monitoring\s*· 3 jobs/, /Housekeeping\s*· \d+ jobs/]);
  // every parseable job is one collapsed summary line
  const first = page.getByTestId("job-row").first();
  await expect(first).toHaveAttribute("data-collapsed", "true");
  await expect(first.getByTestId("job-summary")).toContainText(/every 5 minutes|5 min/i);
  await expect(page.getByRole("textbox", { name: "Job name" })).toHaveCount(0);
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("keyboard: Enter/Space toggle the header and a job; aria-expanded follows", async ({ page }) => {
  const header = page.getByTestId("file-header-toggle");
  await header.focus();
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("file-header").getByRole("textbox", { name: "comment line" }).first()).toBeVisible();
  await page.keyboard.press("Space");
  await expect(header).toHaveAttribute("aria-expanded", "false");

  const job = page.getByTestId("job-row").first();
  const toggle = job.getByTestId("job-toggle");
  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(job.getByRole("textbox", { name: "Job name" })).toBeVisible();
  // remembered for the session (reload keeps it open)
  await page.reload();
  await expect(page.getByTestId("job-row").first().getByTestId("job-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("diff-identical")).toBeVisible(); // opening edits nothing
});

test("a section collapses; the preview column does not move", async ({ page }) => {
  const col = page.getByTestId("builder-preview-col");
  const before = await col.boundingBox();
  const mon = page.getByTestId("section").filter({ hasText: "Monitoring" });
  await expect(mon.getByTestId("job-row")).toHaveCount(3);
  await mon.getByTestId("section-toggle").click();
  await expect(mon.getByTestId("section-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(mon.getByTestId("job-row")).toHaveCount(0);
  await page.getByTestId("job-row").first().getByTestId("job-toggle").click();
  await page.getByTestId("file-header-toggle").click();
  const after = await col.boundingBox();
  expect(after?.x).toBe(before?.x);
  expect(after?.width).toBe(before?.width);
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("a description edit changes exactly that line; undoing it is identical again", async ({ page }) => {
  // the two marker comments sit directly on the pg-backup job: its description
  const job = page.getByTestId("job-row").filter({ has: page.getByTestId("job-description") }).first();
  const desc = job.getByRole("textbox", { name: "Job description" });
  await expect(desc).toHaveCount(2);
  await expect(desc.nth(1)).toHaveValue("PITASKER_COMMENT:Nightly DB backup");
  await desc.nth(1).fill("PITASKER_COMMENT:Nightly DB backup (14 days)");
  await expect(diffChanges(page)).toHaveText(["# PITASKER_COMMENT:Nightly DB backup", "# PITASKER_COMMENT:Nightly DB backup (14 days)"]);
  await desc.nth(1).fill("PITASKER_COMMENT:Nightly DB backup");
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("the summary's Enabled checkbox disables only that line", async ({ page }) => {
  const job = page.getByTestId("job-row").first();
  const enabled = job.getByRole("checkbox", { name: "Enabled" });
  await enabled.uncheck();
  await expect(job.getByTestId("job-summary")).toContainText("disabled");
  const changed = await diffChanges(page).allInnerTexts();
  expect(changed).toHaveLength(2);
  expect(changed[1]).toBe(`# ${changed[0]}`);
  await enabled.check();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("All lines is the flat editor, and the choice persists", async ({ page }) => {
  await page.getByTestId("view-lines").click();
  await expect(page.getByTestId("structured-rows")).toHaveCount(0);
  await expect(page.getByTestId("comment-row").first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Job name" }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("view-lines")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("structured-rows")).toHaveCount(0);
  await page.getByTestId("view-jobs").click();
  await expect(page.getByTestId("structured-rows")).toBeVisible();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
});

test("a new job opens in its editor", async ({ page }) => {
  await page.getByTestId("add-job").click();
  const last = page.getByTestId("job-row").last();
  await expect(last.getByTestId("job-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByRole("textbox", { name: "Job name" })).toHaveValue("new job");
});
