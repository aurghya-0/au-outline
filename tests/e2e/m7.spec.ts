import { expect, test } from "@playwright/test";
import { expectLines, openApp, startEmptyOutline } from "./helpers";

test("searches across outlines, opens a hit and focuses it at the match", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Alpha target in work");
  await page.getByLabel("Outline title").fill("Work notes");
  await page.getByLabel("Outline title").press("Tab");

  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.locator(".outline-empty").click();
  await page.keyboard.type("Beta alpha in personal");
  await page.getByLabel("Outline title").fill("Personal notes");
  await page.getByLabel("Outline title").press("Tab");

  await page.getByRole("button", { name: "Search all outlines" }).click();
  const input = page.getByLabel("Search all outlines input");
  await input.fill("alpha");
  const hits = page.locator(".global-search-hit");
  await expect(hits).toHaveCount(2);
  await expect(hits.nth(0)).toContainText("Work notes");
  await expect(hits.nth(1)).toContainText("Personal notes");
  await input.press("Enter");

  await expect(page.getByLabel("Outline title")).toHaveValue("Work notes");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Alpha target in work");
  const caret = await page.locator("textarea.row-textarea").evaluate((el) => {
    const ta = el as HTMLTextAreaElement;
    return ta.selectionStart;
  });
  expect(caret).toBe(0);

  // Searching within the active outline can also target tags and keeps its results scoped.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+f");
  await page.getByLabel("Search outline").fill("tag:work");
  await expect(page.locator(".search-count")).toHaveText("0 matches");
});

test("renders node mirrors, jumps to targets and shows backlinks and tags", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Target node #work");
  await page.keyboard.press("Enter");
  const rows = page.locator('[data-testid="outline-row"]');
  const targetId = await rows.nth(0).getAttribute("data-node-id");
  expect(targetId).toBeTruthy();
  await page.keyboard.type(`See ((${targetId}|the target)) and #work`);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Another row");

  // Blur the second row by focusing the first.
  await rows.nth(0).locator(".row-text").click();
  const refRow = rows.nth(1);
  const mirror = refRow.locator(".mirror-ref");
  await expect(mirror).toHaveText("the target");
  await expect(mirror).not.toHaveClass(/missing/);
  await mirror.click();
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Target node #work");

  const links = page.locator(".links-bar");
  await expect(links).toContainText("Tags:");
  await expect(links.locator(".tag-chip")).toHaveText(["#work"]);
  await expect(links).toContainText("Referenced by:");
  await expect(links.locator(".backlink-chip")).toHaveAttribute("title", /the target/);

  // Tag chip opens local search filtered by the tag.
  await links.locator(".tag-chip").click();
  await expect(page.getByLabel("Search outline")).toHaveValue("tag:work");
  await expect(page.locator(".search-count")).toHaveText("2 matches");
  await page.keyboard.press("Escape");

  // A reference to a missing node renders as missing rather than breaking the row.
  await rows.nth(2).locator(".row-text").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ((missing-node|gone))");
  await rows.nth(0).locator(".row-text").click();
  await expect(rows.nth(2).locator(".mirror-ref.missing")).toHaveText("gone");
});

test("shows history checkpoints, previews them and restores a checkpoint", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("One");
  // Opening history flushes and captures the current state.
  await page.getByRole("button", { name: "History" }).click();
  const modal = page.getByRole("dialog", { name: "Outline history" });
  await expect(modal).toBeVisible();
  await expect(modal.locator(".history-item").first()).toContainText("Before opening history");
  await modal.getByRole("button", { name: "Close" }).click();

  await expectLines(page, ["One"]);
  await page.locator("textarea.row-textarea").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" two");
  await page.getByRole("button", { name: "History" }).click();
  await expect(modal).toBeVisible();
  const items = modal.locator(".history-item");
  // Newest first: current "One two", then previous "One".
  await expect(items.nth(0)).toContainText("Before opening history");
  await items.nth(1).click();
  await expect(modal.locator(".history-preview-row")).toHaveText(["One"]);
  await modal.getByRole("button", { name: "Restore checkpoint" }).click();
  await expect(modal).toHaveCount(0);
  await expectLines(page, ["One"]);
});
