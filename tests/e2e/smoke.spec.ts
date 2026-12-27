import { expect, test } from "@playwright/test";

test("shell renders and reports startup stages", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "au-outline" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Outlines" }),
  ).toContainText("No outlines yet");
  await expect
    .poll(() =>
      page.evaluate(() => window.__startupMarks?.map((m) => m.stage) ?? []),
    )
    .toEqual(["webview_boot", "react_mounted", "interactive"]);
});
