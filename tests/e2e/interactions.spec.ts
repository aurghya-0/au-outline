import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { dispatchPaste, expectLines, openApp, startEmptyOutline } from "./helpers";

test("Enter on an empty indented row outdents", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("A");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab"); // empty child of A
  await expectLines(page, ["A", "  "]);
  await page.keyboard.press("Enter");
  await expectLines(page, ["A", ""]);
  await page.keyboard.type("B");
  await expectLines(page, ["A", "B"]);
});

test("Enter in the outline title moves focus to the outline", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Row");
  const title = page.getByLabel("Outline title");
  await title.fill("Named");
  await title.press("Enter");
  await expect(title).not.toBeFocused();
  await expect(page.locator("textarea.row-textarea")).toBeFocused();
});

test("rapid outline switches settle on the last chosen outline", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("One");
  await page.getByLabel("Outline title").fill("One");
  await page.getByLabel("Outline title").press("Tab");
  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.getByLabel("Outline title").fill("Two");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Two body");
  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.getByLabel("Outline title").fill("Three");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Three body");
  await page.getByLabel("Outline title").click(); // flush

  // Fire three switches in the same task before the async opens settle.
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".outline-open")];
    const clickByTitle = (title: string) => {
      buttons.find((b) => (b.textContent ?? "").trim() === title)?.click();
    };
    clickByTitle("One");
    clickByTitle("Two");
    clickByTitle("Three");
    clickByTitle("One");
  });
  await expect(page.getByLabel("Outline title")).toHaveValue("One");
  await expectLines(page, ["One"]);
  await page.waitForTimeout(300);
  await expect(page.getByLabel("Outline title")).toHaveValue("One");
  await expectLines(page, ["One"]);

  // Everything remains intact.
  await page.getByRole("button", { name: "Two", exact: true }).click();
  await expectLines(page, ["Two body"]);
  await page.getByRole("button", { name: "Three", exact: true }).click();
  await expectLines(page, ["Three body"]);
});

test("sync propagates edits, titles, and new outlines across multiple outlines", async ({
  browser,
}) => {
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
  await a.keyboard.type("Personal base");
  await a.getByLabel("Outline title").click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  await openApp(b);
  await configure(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  // Background sync may replace the "Synced outline" placeholders with real titles.
  await expect(sidebarB.getByRole("button", { name: "Work", exact: true })).toHaveCount(1, {
    timeout: 10_000,
  });
  await expect(sidebarB.getByRole("button", { name: "Personal", exact: true })).toHaveCount(1, {
    timeout: 10_000,
  });
  // Open both so B has local copies with sync state.
  await sidebarB.getByRole("button", { name: "Work", exact: true }).click();
  await expect.poll(async () => b.getByLabel("Outline title").inputValue(), { timeout: 10_000 }).toBe("Work");
  await sidebarB.getByRole("button", { name: "Personal", exact: true }).click();
  await expect.poll(async () => b.getByLabel("Outline title").inputValue(), { timeout: 10_000 }).toBe("Personal");
  await expectLines(b, ["Personal base"]);

  // A edits Personal and immediately switches to Work. The blur+switch push
  // must still reach the server without reopening Personal.
  await a.getByRole("button", { name: "Personal", exact: true }).click();
  await expectLines(a, ["Personal base"]);
  await a.locator("textarea.row-textarea").click();
  await a.keyboard.press("End");
  await a.keyboard.type(" + edit");
  await a.getByRole("button", { name: "Work", exact: true }).click();
  await expect(a.getByLabel("Outline title")).toHaveValue("Work");
  await a.waitForTimeout(500);

  // B, sitting on Personal, pulls the edit.
  await b.getByRole("button", { name: "Sync now" }).click();
  await expect(b.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await expectLines(b, ["Personal base + edit"]);

  // A renames Work, B sees the new title after opening Work.
  await a.getByLabel("Outline title").fill("Work renamed");
  await a.getByLabel("Outline title").press("Tab");
  await a.getByRole("button", { name: "Sync now" }).click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await sidebarB.getByRole("button", { name: "Work", exact: true }).click();
  await expect(b.getByLabel("Outline title")).toHaveValue("Work renamed", { timeout: 10_000 });
  await expect(sidebarB.getByRole("button", { name: "Work renamed", exact: true })).toHaveCount(1);

  // A creates and syncs a third outline; B's Sync now discovers it.
  await a.getByRole("button", { name: "+ New outline" }).click();
  await a.getByLabel("Outline title").fill("Third");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Third body");
  await a.getByLabel("Outline title").click();
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await b.getByRole("button", { name: "Sync now" }).click();
  // Background sync may replace the "Synced outline" placeholder with the real title.
  const third = sidebarB.getByRole("button", { name: /^(Synced outline|Third)$/ });
  await expect(third).toHaveCount(1, { timeout: 10_000 });
  await third.click();
  await expect(b.getByLabel("Outline title")).toHaveValue("Third", { timeout: 10_000 });
  await expectLines(b, ["Third body"]);

  await ctxA.close();
  await ctxB.close();
});

test("deleting a zoomed root recovers the full outline", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Root");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid2");
  await expectLines(page, ["Root", "  Kid", "  Kid2"]);
  await page.keyboard.press("Control+]"); // open Kid2 node page
  await expect(page.getByLabel("Page title")).toHaveValue("Kid2");
  await page.keyboard.press("Control+Shift+Backspace"); // delete page node
  await expect(page.locator(".node-page-header")).toHaveCount(0);
  await expectLines(page, ["Root", "  Kid"]);
});

test("multiline rows persist and stay grouped", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Line 1");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Line 2");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Line 1\nLine 2");
  // ArrowUp from the second line stays in the same multiline row.
  await page.keyboard.press("ArrowUp");
  const pos = await page
    .locator("textarea.row-textarea")
    .evaluate((el) => (el as HTMLTextAreaElement).selectionStart);
  expect(pos).toBeLessThan("Line 1".length + 1);
  await page.getByRole("button", { name: "+ New outline" }).click(); // blur + switch persists
  await expect(page.getByRole("button", { name: "My outline", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "My outline", exact: true }).click();
  await expectLines(page, ["Line 1\nLine 2"]);
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expectLines(page, ["Line 1\nLine 2"]);
});

test("deleting the last row returns to the empty state and Enter works", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Only");
  await expectLines(page, ["Only"]);
  await page.keyboard.press("Control+Shift+Backspace");
  await expect(page.locator(".outline-empty")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("textarea.row-textarea")).toBeFocused();
  await page.keyboard.type("Again");
  await expectLines(page, ["Again"]);
});

test("clicking a search result jumps and clears an unrelated zoom", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Alpha");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Sibling");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Beta target");
  await expectLines(page, ["Alpha", "  Child", "Sibling", "Beta target"]);

  await page.locator(".row-text", { hasText: /^Alpha$/ }).click();
  await page.keyboard.press("Control+]");
  await expect(page.getByLabel("Page title")).toHaveValue("Alpha");
  await page.keyboard.press("Control+f");
  const search = page.getByRole("textbox", { name: "Search outline" });
  await search.fill("target");
  await expect(page.locator(".search-count")).toHaveText("1 match");
  await page.locator(".search-result-button").click();
  await expect(page.locator(".node-page-header")).toHaveCount(0);
  await expectLines(page, ["Alpha", "  Child", "Sibling", "Beta target"]);
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Beta target");
});

test("paste with subtree fills an empty row and is one undo step", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Source");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid");
  await page.keyboard.press("Tab");
  await expectLines(page, ["Source", "  Kid"]);
  await page.locator(".row-text", { hasText: /^Source$/ }).click();
  const copied = await page.evaluate(() => {
    const el = document.querySelector("textarea.row-textarea")!;
    const dt = new DataTransfer();
    const ev = new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return dt.getData("application/x-au-outline-subtree");
  });
  expect(copied).not.toBe("");
  // Paste onto a fresh empty outline row.
  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.locator(".outline-empty").click();
  await dispatchPaste(page, {
    "application/x-au-outline-subtree": copied,
    "text/plain": "- Source\n  - Kid",
  });
  await expectLines(page, ["Source", "  Kid"]);
  await page.keyboard.press("Control+z");
  await expectLines(page, [""]);
});
