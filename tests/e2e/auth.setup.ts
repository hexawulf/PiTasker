import { test as setup, expect } from "@playwright/test";
import { password } from "./helpers";

setup("log in", async ({ page }) => {
  // "/" is the public landing page since 2.4.0; deep links still go to /login.
  await page.goto("/tasks");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByTestId("login-username").fill("admin");
  await page.getByTestId("login-password").fill("wrong-password");
  await page.getByTestId("login-submit").click();
  await expect(page.getByRole("alert")).toContainText("Invalid username or password");
  await page.getByTestId("login-password").fill(password());
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/tasks$/); // Tasks (the Builder) is the home tab since 4.0
  await page.context().storageState({ path: ".e2e/state.json" });
});
