// README screenshots from the E2E harness (scripts/e2e-server.sh): the demo
// crontab, the fixture fleet and the scratch database, never a real host.
//   PITASKER_SCREENSHOT_HOSTNAME=alpha npm run screenshots   (PITASKER_TEST_PG_URL set, as for test:e2e)
// The hostname shim (tests/screenshots/hostname-shim.cjs) gives the hub a
// neutral name, and the fixture hosts live in a fresh /tmp/pitasker-demo.XXXXXX (their
// paths show in the script picker and on Fleet). Every page is checked for real-looking identifiers — private
// addresses, emails, fleet host names and the clone's own path — before it is
// captured. 4.0: the Builder (desktop + 390 px, light + dark) and Fleet.
import fs from "fs";
import os from "os";
import path from "path";
import { expect, test, type Page } from "@playwright/test";
import { resetState } from "../e2e/helpers";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const OUT = path.join(ROOT, "docs", "screenshots");
const DEMO = fs.readFileSync(path.join(ROOT, "tests", "fixtures", "crontab.demo"), "utf8");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Anything that looks like a private address, an email, a real host name, a
// real home directory, the path of this clone, or the real user@ (the shim
// shows demo@alpha).
const FORBIDDEN = new RegExp(
  String.raw`\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+|@[a-z0-9-]+\.[a-z]{2,}|\bpi?apps\d*\b|\blinux(?:svr|ws)\d*\b|(?<![\w.-])/home/(?!user\b)[a-z]|` + escape(ROOT) + String.raw`|\b` + escape(os.userInfo().username) + "@",
  "i",
);

async function login(page: Page) {
  const password = fs.readFileSync(path.join(ROOT, ".e2e", "password"), "utf8").trim();
  await page.goto("/login");
  await page.getByTestId("login-username").fill("admin");
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/(fleet|tasks)$/);
}

async function check(page: Page, file: string) {
  await page.waitForLoadState("networkidle");
  // the Builder's context line is "<owner>@<node> · …" (4.0.2): its owner is
  // the Owner select's zk/root, not a login. Allowed ONLY with the shim's
  // neutral host name, so a real host there still fails the check.
  const shim = escape(process.env.PITASKER_SCREENSHOT_HOSTNAME ?? "\0");
  const text = (await page.locator("body").innerText()).replace(new RegExp(`^(?:zk|root)@${shim}(?= · )`, "gm"), "");
  expect(text.match(FORBIDDEN)?.[0] ?? null, `${file}: real-looking identifier on the page`).toBeNull();
}

async function capture(page: Page, file: string) {
  await check(page, file);
  await page.screenshot({ path: path.join(OUT, file) });
}

/** The Builder with one edit, so the diff, timeline, lint and output show it. */
async function builderWithEdit(page: Page) {
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  // the Jobs view (4.0.2) opens with every job collapsed: open db-backup first
  await page.getByTestId("job-row").filter({ hasText: "db-backup" }).first().getByTestId("job-toggle").click();
  const job = page.locator('[data-testid="job-row"]:has(input[aria-label="Job name"][value="db-backup"])');
  await expect(job).toHaveCount(1);
  await job.locator('[data-mode="advanced"]').click();
  await job.getByTestId("cron-expr").fill("30 2 * * *");
  await expect(page.getByTestId("draft-status")).toContainText("Draft saved", { timeout: 10_000 });
}

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });

test.beforeAll(async () => {
  await resetState(DEMO);
});

test("Builder (desktop + 390 px, light + dark) and Fleet", async ({ page }) => {
  await login(page);
  await page.evaluate(() => localStorage.setItem("pitasker-ui-theme", "light"));
  await builderWithEdit(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, "tasks.png");
  const col = page.getByTestId("builder-preview-col");
  await check(page, "builder-panels.png");
  await col.screenshot({ path: path.join(OUT, "builder-panels.png") });

  await page.goto("/fleet");
  await expect(page.getByTestId("host-chip").first()).toBeVisible();
  await capture(page, "fleet.png");

  await page.evaluate(() => localStorage.setItem("pitasker-ui-theme", "dark"));
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  await capture(page, "tasks-dark.png");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => localStorage.setItem("pitasker-ui-theme", "light"));
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  await capture(page, "tasks-390.png");
  await page.evaluate(() => localStorage.setItem("pitasker-ui-theme", "dark"));
  await page.goto("/tasks");
  await expect(page.getByTestId("builder")).toBeVisible();
  await capture(page, "tasks-390-dark.png");
});
