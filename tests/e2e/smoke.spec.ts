import { expect, test } from "@playwright/test";
import { openApp } from "./helpers";

test("shell renders, creates the first outline and reports startup stages", async ({ page }) => {
  await openApp(page);
  await expect(page.getByRole("heading", { name: "au-outline" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("My outline");
  await expect(page.locator(".outline-empty")).toContainText("Empty outline");
  await expect(page.getByRole("status")).toContainText("Saved locally");
  await expect
    .poll(() => page.evaluate(() => window.__startupMarks?.map((m) => m.stage) ?? []))
    .toEqual(["webview_boot", "react_mounted", "interactive", "outline_ready"]);
});

test("theme switch overrides a dark system preference and persists", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "dark");

  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("button", { name: "Switch to dark mode" })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(244, 240, 230)");

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(244, 240, 230)");

  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe("rgb(23, 22, 20)");
});
