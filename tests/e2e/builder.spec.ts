// The Crontab Builder (Tasks, 4.0 B2) against the hub's fake crontab
// (.e2e/crontab = tests/fixtures/crontab.curated) and the fixture fleet hosts.
// Nothing writes anything: the only server-side effect is the Builder's own
// draft (PUT /api/drafts), which never leaves the hub.
import { expect, test, crontab } from "./helpers";

const LIVE = crontab();

test.beforeEach(async ({ page }) => {
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
});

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
  await expect(page.getByTestId("diff")).toContainText("added: 15 7 * * * /home/zk/bin/pg-backup");
  await expect(page.getByTestId("diff")).toContainText("removed: 4 7 * * * /home/zk/bin/pg-backup");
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

test("a new blank crontab starts empty; the live file stays untouched", async ({ page }) => {
  await page.getByTestId("new-blank").click();
  await expect(page.getByText("No rows")).toBeVisible();
  await expect(page.getByTestId("diff")).toBeVisible(); // everything is new
  await page.getByTestId("discard-draft").click();
  await expect(page.getByTestId("diff-identical")).toBeVisible();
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
