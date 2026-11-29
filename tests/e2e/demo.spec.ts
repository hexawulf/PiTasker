import AxeBuilder from "@axe-core/playwright";
import { expect, test, expectNoHorizontalScroll } from "./helpers";

test("public demo uses synthetic tasks, runs, and fleet fixtures without API calls", async ({ page }) => {
  const apiRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url());
  });
  await page.goto("/demo");
  await expect(page.getByTestId("demo-banner")).toContainText("makes no API requests");
  await expect(page.getByRole("heading", { level: 1, name: "Cron and task overview" })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(3);
  await page.getByTestId("demo-tab-runs").click();
  await expect(page.getByTestId("demo-runs")).toContainText("database-backup");
  await page.getByTestId("demo-tab-fleet").click();
  await expect(page.getByTestId("demo-fleet")).toContainText("demo-hub");
  await expect(page.getByTestId("demo-fleet")).toContainText("agent-3");
  await expect(page.getByTestId("demo-fleet")).toContainText("update available");
  expect(apiRequests).toEqual([]);
});

for (const theme of ["light", "dark"] as const) {
  test(`public demo is accessible in ${theme} theme`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("pitasker-ui-theme", value), theme);
    await page.goto("/demo");
    await expect(page.getByTestId("demo-banner")).toBeVisible();
    await expectNoHorizontalScroll(page);
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(result.violations.map((violation) => violation.id)).toEqual([]);
  });
}
