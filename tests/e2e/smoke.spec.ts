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
