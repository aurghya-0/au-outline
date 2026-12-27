import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { dispatchPaste, expectLines, openApp, outlineLines, startEmptyOutline } from "./helpers";

test("uncommitted text survives immediate reload", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Quick note");
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expectLines(page, ["Quick note"]);
});

test("empty outline accepts Enter without a click", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Enter");
  await expect(page.locator("textarea.row-textarea")).toBeVisible();
  await page.keyboard.type("First");
  await expectLines(page, ["First"]);
});

test("switching outlines preserves edits, titles, and last opened", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("First note");
  // Switch immediately, without waiting for the debounce.
  await page.getByRole("button", { name: "+ New outline" }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("Untitled outline");
  await page.locator(".outline-empty").click();
  await page.keyboard.type("Second draft");
  await page.getByRole("button", { name: "My outline", exact: true }).click();
  await expectLines(page, ["First note"]);

  await page.getByLabel("Outline title").fill("Journal");
  await page.getByLabel("Outline title").press("Tab");
  await page.getByRole("button", { name: "Untitled outline", exact: true }).click();
  await expectLines(page, ["Second draft"]);
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByLabel("Outline title")).toHaveValue("Untitled outline");
  await expectLines(page, ["Second draft"]);
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("Journal");
});

test("deleting non-current and last outlines works and persists", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Keep this");
  await page.getByLabel("Outline title").fill("Keep");
  await page.getByLabel("Outline title").press("Tab");
  await page.getByRole("button", { name: "+ New outline" }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("Untitled outline");
  await page.locator(".outline-empty").click();
  await page.keyboard.type("Delete this");
  await page.getByLabel("Outline title").fill("Throwaway");
  await page.getByLabel("Outline title").press("Tab");

  // Delete non-current.
  await page.getByRole("button", { name: "Delete Keep" }).click();
  await page.getByRole("button", { name: "Confirm delete Keep" }).click();
  await expect(page.getByRole("complementary", { name: "Outlines" })).not.toContainText("Keep");
  await expect(page.getByLabel("Outline title")).toHaveValue("Throwaway");
  await expectLines(page, ["Delete this"]);

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByRole("complementary", { name: "Outlines" })).not.toContainText("Keep");
  await expectLines(page, ["Delete this"]);

  // Delete the only remaining outline → fresh empty outline.
  await page.getByRole("button", { name: "Delete Throwaway" }).click();
  await page.getByRole("button", { name: "Confirm delete Throwaway" }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("My outline");
  await expect(page.locator(".outline-empty")).toBeVisible();
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("My outline");
  await expect(page.locator(".outline-empty")).toBeVisible();
});

test("search works after switching and finds pending edits", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Alpha needle");
  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.locator(".outline-empty").click();
  await page.keyboard.type("Beta pending");
  await page.keyboard.press("Control+f");
  const search = page.getByRole("textbox", { name: "Search outline" });
  await search.fill("needle");
  await expect(page.locator(".search-count")).toHaveText("0 matches");
  await search.fill("pending");
  await expect(page.locator(".search-count")).toHaveText("1 match");
  await page.getByRole("button", { name: "My outline", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Search outline" })).toHaveCount(0);
  await expectLines(page, ["Alpha needle"]);
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Search outline" }).fill("needle");
  await expect(page.locator(".search-count")).toHaveText("1 match");
  await page.keyboard.press("Escape");
});

test("multi-line paste into an empty focused row fills it", async ({ page }) => {
  await openApp(page);
  await page.keyboard.press("Enter");
  await page.locator("textarea.row-textarea").waitFor();
  await dispatchPaste(page, { "text/plain": "First\n  Child\nSecond" });
  await expectLines(page, ["First", "  Child", "Second"]);
});

test("move, collapse shortcut, and navigation keys", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("A");
  await page.keyboard.press("Enter");
  await page.keyboard.type("B");
  await page.keyboard.press("Enter");
  await page.keyboard.type("C");
  await expectLines(page, ["A", "B", "C"]);

  // Move C up twice with Alt+Shift+ArrowUp (focus should remain on C).
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expectLines(page, ["A", "C", "B"]);
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expectLines(page, ["C", "A", "B"]);
  await expect(page.locator("textarea.row-textarea")).toHaveValue("C");

  // Ctrl+Enter collapses/expands, focus remains.
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid");
  await page.keyboard.press("Tab");
  await expectLines(page, ["C", "A", "  Kid", "B"]);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Control+Enter");
  await expectLines(page, ["C", "A", "B"]);
  await page.keyboard.press("Control+Enter");
  await expectLines(page, ["C", "A", "  Kid", "B"]);

  // Home/End navigation.
  await page.keyboard.press("Control+Home");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("C");
  await page.keyboard.press("Control+End");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("B");
});

test("single-line paste at caret and multi-line paste with trailing newline", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Hello world");
  await page.keyboard.press("Home");
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("big ");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Hello big world");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Anchor");
  await page.locator("textarea.row-textarea").evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "P1\n  P1a\nP2\n\n");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expectLines(page, ["Hello big world", "Anchor", "P1", "  P1a", "P2"]);
});

test("sync across multiple outlines and devices", async ({ browser }) => {
  const SYNC_URL = "http://127.0.0.1:8787";
  const SYNC_TOKEN = "test-token";
  await fetch(`${SYNC_URL}/__reset`, { method: "POST" });
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  async function configure(page: Page): Promise<void> {
    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Sync settings" });
    await dialog.getByLabel("Sync server URL").fill(SYNC_URL);
    await dialog.getByLabel("Sync token").fill(SYNC_TOKEN);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
  }

  await openApp(a);
  await a.getByLabel("Outline title").fill("Work");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Work item");
  await a.getByLabel("Outline title").click();
  await configure(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  await a.getByRole("button", { name: "+ New outline" }).click();
  await a.getByLabel("Outline title").fill("Personal");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Personal item");
  await a.getByLabel("Outline title").click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  // Profile B sees both outlines.
  await openApp(b);
  await configure(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: "Synced outline", exact: true })).toHaveCount(2, {
    timeout: 10_000,
  });
  const seen: Record<string, string[]> = {};
  while ((await sidebarB.getByRole("button", { name: "Synced outline", exact: true }).count()) > 0) {
    await sidebarB.getByRole("button", { name: "Synced outline", exact: true }).first().click();
    await expect
      .poll(async () => b.getByLabel("Outline title").inputValue(), { timeout: 10_000 })
      .toMatch(/^(Work|Personal)$/);
    const title = await b.getByLabel("Outline title").inputValue();
    seen[title] = await outlineLines(b);
    await expect(sidebarB.getByRole("button", { name: title, exact: true })).toHaveCount(1);
  }
  expect(seen).toEqual({ Work: ["Work item"], Personal: ["Personal item"] });

  // Edit Personal on B, switch away before the push debounce; A should still
  // receive it after returning/opening Personal.
  await sidebarB.getByRole("button", { name: "Personal", exact: true }).click();
  await expectLines(b, ["Personal item"]);
  await b.locator("textarea.row-textarea").click();
  await b.keyboard.press("End");
  await b.keyboard.type(" + edit");
  await sidebarB.getByRole("button", { name: "Work", exact: true }).click();
  await b.getByRole("button", { name: "Sync now" }).click();
  await b.getByRole("button", { name: "Personal", exact: true }).click();
  await b.getByRole("button", { name: "Sync now" }).click();
  await expect(b.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await b.getByRole("button", { name: "Work", exact: true }).click();
  await a.getByRole("button", { name: "Work", exact: true }).click();
  await a.getByRole("button", { name: "Sync now" }).click();
  await a.getByRole("button", { name: "Personal", exact: true }).click();
  await expectLines(a, ["Personal item + edit"]);

  await ctxA.close();
  await ctxB.close();
});
