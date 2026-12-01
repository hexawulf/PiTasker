// The Builder's Lint panel and 24 h timeline (4.0 B4) on the beta fixture:
//   */5  status-poll (logs to ~/logs)   */10 old-sync (missing script, no log)
//   30 2 nightly (no log)               0 6 curl … Authorization: [REDACTED]
import { expect, test } from "./helpers";

test.beforeEach(async ({ page }) => {
  // these tests drive the flat row editor: the "All lines" view (4.0.2;
  // the grouped Jobs view has its own spec, jobs-view.spec.ts)
  await page.addInitScript(() => localStorage.setItem("pitasker:tasks-view", "lines"));
  await page.goto("/tasks?host=beta");
  await expect(page.getByTestId("builder")).toBeVisible();
  await page.evaluate(() => fetch("/api/fleet/beta?refresh=1", { credentials: "same-origin" }));
  await page.reload();
  await expect(page.getByTestId("builder")).toBeVisible();
});

// an edit autosaves a draft for beta: remove it, so later specs load beta's
// live file (the server's CSRF guard wants JSON on a DELETE)
test.afterEach(async ({ page }) => {
  await page.evaluate(() => fetch("/api/drafts/beta/zk", { method: "DELETE", credentials: "same-origin", headers: { "Content-Type": "application/json" } }));
});

test("the lint panel lists the plan's warnings for the live file, per line, as advice only", async ({ page }) => {
  const panel = page.getByTestId("lint-panel");
  await expect(panel).toBeVisible();
  const item = (code: string) => panel.locator(`[data-testid="lint-item"][data-code="${code}"]`);
  await expect(item("script-missing")).toHaveCount(1);
  await expect(item("script-missing")).toContainText("old-sync");
  await expect(item("secret")).toHaveCount(1);
  await expect(item("secret")).toContainText("put it in a file the script sources");
  // old-sync, nightly and the curl line have no log redirect; status-poll does
  await expect(item("no-log")).toHaveCount(3);
  // lint never blocks: the output panel still offers Changes only
  await expect(page.getByTestId("changes-only-toggle")).toBeEnabled();
});

test("the timeline draws one lane per enabled job; a fourth job at 06:00 is a pile-up, marked and linted", async ({ page }) => {
  const tl = page.getByTestId("timeline");
  await expect(tl).toBeVisible();
  await expect(tl.getByTestId("timeline-lane")).toHaveCount(4);
  await expect(tl).toContainText("4 jobs, 434 runs a day"); // 288 + 144 + 1 + 1
  await expect(tl.getByTestId("pileup-mark")).toHaveCount(0);

  // move nightly to 06:00: status-poll, old-sync, curl and nightly fire together
  // by its name field: every card's script picker lists "nightly" too
  const nightly = page.locator('[data-testid="job-row"]:has(input[aria-label="Job name"][value="nightly"])');
  await expect(nightly).toHaveCount(1);
  await nightly.locator('[data-mode="advanced"]').click();
  await nightly.getByTestId("cron-expr").fill("0 6 * * *");
  await expect(tl.getByTestId("pileup-mark")).toHaveCount(1);
  await expect(tl.getByTestId("timeline-pileups")).toContainText("1 pile-up minute");
  await expect(page.locator('[data-testid="lint-item"][data-code="pile-up"]')).toContainText("4 jobs fire in the same minute at 06:00");
});

test("at 390 px the timeline and lint panel fit the width (no horizontal scroll)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  for (const id of ["timeline", "lint-panel"]) {
    const box = page.getByTestId(id);
    await expect(box).toBeVisible();
    const { sw, cw } = await box.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(sw, `${id} overflows`).toBeLessThanOrEqual(cw);
  }
  const doc = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(doc.sw).toBeLessThanOrEqual(doc.cw);
});
