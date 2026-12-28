import { expect, test } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { expectLines, openApp, startEmptyOutline } from "./helpers";

async function createRows(page: Page, texts: string[]): Promise<void> {
  await startEmptyOutline(page);
  for (let i = 0; i < texts.length; i++) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.type(texts[i]!);
  }
}

test("sidebar has no masthead icon and starts with the new outline action", async ({ page }) => {
  await openApp(page);
  await expect(page.locator(".sidebar-masthead, .sidebar-emblem")).toHaveCount(0);
  await expect(page.locator(".sidebar").locator("> *").first()).toHaveClass("new-outline");
});

test("focused node shows a hierarchy banking line up to its root ancestor", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Root");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Grandchild");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("Other");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Another root");
  const rowList = page.locator('[data-testid="outline-row"]');
  await rowList.nth(2).locator(".row-text-body").click();

  const path = page.locator('[data-testid="hierarchy-path"] path');
  await expect.poll(() => path.getAttribute("d")).toMatch(/^M .+ V .+ H .+ V .+ H .+$/);

  // Focusing a top-level row clears the nested trail.
  await rowList.nth(0).locator(".row-text-body").click();
  await expect(page.locator('[data-testid="hierarchy-path"]')).toHaveCount(0);
});

test("inline #tags are clickable and open the tag-filtered search", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["Plan #Work", "Second row"]);
  const rowList = page.locator('[data-testid="outline-row"]');
  const tag = rowList.nth(0).locator(".tag-ref");
  await expect(tag).toHaveText("#Work");
  await tag.click();
  await expect(page.getByLabel("Search outline")).toHaveValue("tag:work");
  await expect(page.locator(".search-result-row")).toHaveCount(1);
  await expect(page.locator(".search-result-row")).toContainText("Plan #Work");
});

test("row controls, status chips and first-line text share one vertical center", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["Alpha", "Beta"]);
  const rows = page.locator('[data-testid="outline-row"]');
  const centers = (row: Locator, selectors: string[]) =>
    row.evaluate((el, sels) => {
      const rowRect = el.getBoundingClientRect();
      return {
        row: rowRect.top + rowRect.height / 2,
        parts: sels.map((sel) => {
          const target = el.querySelector(sel);
          if (!target) throw new Error(`missing ${sel}`);
          const rect = target.getBoundingClientRect();
          return { sel, center: rect.top + rect.height / 2 };
        }),
      };
    }, selectors);

  const focused = await centers(rows.nth(1), [".drag-handle", ".bullet", ".row-edit", ".row-textarea", ".row-status", ".status-chip"]);
  for (const part of focused.parts) expect(Math.abs(part.center - focused.row)).toBeLessThanOrEqual(0.5);

  await rows.nth(0).hover();
  const idle = await centers(rows.nth(0), [".drag-handle", ".bullet", ".row-text", ".row-status", ".status-chip"]);
  for (const part of idle.parts) expect(Math.abs(part.center - idle.row)).toBeLessThanOrEqual(0.5);
});

test("progress and horizon chips cycle on click, undo and persist", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["Alpha", "Beta"]);
  const rowList = page.locator('[data-testid="outline-row"]');
  const first = rowList.nth(0);
  await first.hover();
  const progress = first.locator('[data-testid="progress-chip"]');
  const horizon = first.locator('[data-testid="horizon-chip"]');
  await expect(progress).toHaveAttribute("data-status", "none");
  await expect(horizon).toHaveAttribute("data-status", "none");

  await progress.click();
  await expect(progress).toHaveAttribute("data-status", "todo");
  await expect(progress).toHaveText("TODO");
  await progress.click();
  await expect(progress).toHaveAttribute("data-status", "doing");
  await expect(progress).toHaveText("DOING");
  await progress.click();
  await expect(progress).toHaveAttribute("data-status", "done");
  await expect(progress).toHaveText("DONE");
  await progress.click();
  await expect(progress).toHaveAttribute("data-status", "none");

  await horizon.click();
  await expect(horizon).toHaveAttribute("data-status", "now");
  await expect(horizon).toHaveText("NOW");
  await horizon.click();
  await expect(horizon).toHaveAttribute("data-status", "later");
  await expect(horizon).toHaveText("LATER");

  // The row stays visible with set statuses after the pointer leaves.
  await rowList.nth(1).hover();
  await expect(first.locator('[data-testid="horizon-chip"]')).toHaveText("LATER");

  // Undo reverts the last status mutation, not the text.
  await page.keyboard.press("Control+z");
  await expect(first.locator('[data-testid="horizon-chip"]')).toHaveAttribute("data-status", "now");
  await page.keyboard.press("Control+Shift+z");
  await expect(first.locator('[data-testid="horizon-chip"]')).toHaveAttribute("data-status", "later");

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  const reloaded = page.locator('[data-testid="outline-row"]').nth(0);
  await expect(reloaded.locator('[data-testid="horizon-chip"]')).toHaveAttribute("data-status", "later");
  await expectLines(page, ["Alpha", "Beta"]);
});
