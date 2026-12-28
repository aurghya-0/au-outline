import fs from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  dispatchClipboardCopy,
  dispatchPaste,
  expectLines,
  focusRowByText,
  openApp,
  outlineLines,
  startEmptyOutline,
} from "./helpers";

async function waitForIndexTitle(page: Page, title: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((expected) => {
        const raw = localStorage.getItem("au-outline:index") ?? "";
        return raw.includes(JSON.stringify(expected));
      }, title),
    )
    .toBe(true);
}

async function waitForSavedRecord(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const keys = Object.keys(localStorage).filter((k) => k.startsWith("au-outline:outline:"));
        return keys.some((k) => {
          try {
            const data = JSON.parse(localStorage.getItem(k) ?? "{}") as { recordsB64?: unknown[] };
            return Array.isArray(data.recordsB64) && data.recordsB64.length > 0;
          } catch {
            return false;
          }
        });
      }),
    )
    .toBe(true);
}

test("typing, split, indent, outdent, collapse and undo/redo", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);

  await page.keyboard.type("Hello");
  await page.keyboard.press("Enter");
  await page.keyboard.type("World");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  await expectLines(page, ["Hello", "  World", "  Two"]);

  await page.keyboard.press("Shift+Tab");
  await expectLines(page, ["Hello", "  World", "Two"]);

  await page.getByRole("button", { name: "Collapse" }).click();
  await expectLines(page, ["Hello", "Two"]);
  await page.getByRole("button", { name: "Expand" }).click();
  await expectLines(page, ["Hello", "  World", "Two"]);

  // undo: expand → collapse → outdent; redo brings them back
  await page.keyboard.press("Control+z");
  await expectLines(page, ["Hello", "Two"]);
  await page.keyboard.press("Control+z");
  await expectLines(page, ["Hello", "  World", "Two"]);
  await page.keyboard.press("Control+Shift+z");
  await expectLines(page, ["Hello", "Two"]);
  await page.keyboard.press("Control+Shift+z");
  await expectLines(page, ["Hello", "  World", "Two"]);
});

test("splits mid-text, merges on backspace at position 0 and deletes with semantics", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);

  await page.keyboard.type("Hello world");
  await page.keyboard.press("Home");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expectLines(page, ["Hello", " world"]);
  await page.keyboard.press("Home");
  await page.keyboard.type("big");
  await expectLines(page, ["Hello", "big world"]);

  // Backspace at position 0 merges into previous row
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await expectLines(page, ["Hellobig world"]);

  // Parent with text + child: delete clears text first, second delete promotes the child
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Parent");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid");
  await page.keyboard.press("Tab");
  await expectLines(page, ["Hellobig world", "Parent", "  Kid"]);
  await page.keyboard.press("ArrowLeft"); // keep caret inside Kid
  await page.keyboard.press("ArrowUp"); // move focus to Parent (same column)
  await page.keyboard.press("Control+Shift+Backspace");
  await expectLines(page, ["Hellobig world", "", "  Kid"]);
  await page.keyboard.press("Control+Shift+Backspace");
  await expectLines(page, ["Hellobig world", "Kid"]);
});

test("pastes multi-line text as a tree and round-trips a copied subtree", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Anchor");
  await expectLines(page, ["First", "Anchor"]);

  await dispatchPaste(page, { "text/plain": "P1\n  P1a\nP2" });
  await expectLines(page, ["First", "Anchor", "P1", "  P1a", "P2"]);

  // Copy the Anchor subtree (empty selection → subtree copy event)
  await focusRowByText(page, "Anchor");
  const copied = await dispatchClipboardCopy(page, "copy");
  expect(copied.prevented).toBe(true);
  expect(copied.data.plain).toBe("- Anchor");
  expect(copied.data.subtree).toContain("au-outline/subtree");

  // Cut P1 (with its child) and paste the copied subtree in its place
  await focusRowByText(page, "P1");
  const cut = await dispatchClipboardCopy(page, "cut");
  expect(cut.data.plain).toBe("- P1\n  - P1a");
  await expectLines(page, ["First", "Anchor", "P2"]);

  await dispatchPaste(page, {
    "text/plain": cut.data.plain,
    "application/x-au-outline-subtree": cut.data.subtree,
  });
  await expectLines(page, ["First", "Anchor", "P2", "P1", "  P1a"]);

  await dispatchPaste(page, {
    "text/plain": copied.data.plain,
    "application/x-au-outline-subtree": copied.data.subtree,
  });
  await expectLines(page, ["First", "Anchor", "P2", "P1", "  P1a", "Anchor"]);
});

test("opens a node as its own page and navigates back out", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Root");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Kid2");
  await page.keyboard.press("Tab"); // indent under Kid
  await expectLines(page, ["Root", "  Kid", "    Kid2"]);

  await page.keyboard.press("Control+]");
  await expect(page.getByLabel("Page title")).toHaveValue("Kid2");
  await expect(page.locator(".node-page-header")).toContainText("Root");
  await expect(page.locator(".node-page-header")).toContainText("Kid");
  await expect(page.locator(".outline-empty")).toContainText("No child items");
  await expect(page).toHaveURL(/#\/outline\/.+\/node\/.+/);

  await page.keyboard.press("Control+[");
  await expect(page.getByLabel("Page title")).toHaveValue("Kid");
  await expectLines(page, ["Kid2"]);
  await page.keyboard.press("Control+[");
  await expect(page.getByLabel("Page title")).toHaveValue("Root");
  await expectLines(page, ["Kid", "  Kid2"]);
  await page.keyboard.press("Control+[");
  await expect(page.locator(".node-page-header")).toHaveCount(0);
  await expectLines(page, ["Root", "  Kid", "    Kid2"]);
  await expect(page).toHaveURL(/#\/outline\/[^/]+$/);
});

test("node pages survive reload and browser back returns to the outline", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Parent");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+]");
  await expect(page.getByLabel("Page title")).toHaveValue("Child");
  await expect(page).toHaveURL(/#\/outline\/.+\/node\/.+/);

  await page.reload();
  await page.getByLabel("Page title").waitFor();
  await expect(page.getByLabel("Page title")).toHaveValue("Child");
  await expect(page.locator(".node-page-header")).toContainText("Parent");

  await page.goBack();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.locator(".node-page-header")).toHaveCount(0);
  await expectLines(page, ["Parent", "  Child"]);
});

test("edits a node on its page and navigates via breadcrumbs", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Parent");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+]");
  await expect(page.getByLabel("Page title")).toHaveValue("Child");
  await page.getByLabel("Page title").fill("Child renamed");
  await page.getByLabel("Page title").press("Enter");
  await expect(page.locator(".outline-empty")).toBeFocused();

  await page.locator(".node-breadcrumb").getByRole("button", { name: "Parent" }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Parent");
  await expectLines(page, ["Child renamed"]);
  await page.locator(".node-breadcrumb").getByRole("button", { name: "My outline" }).click();
  await expect(page.locator(".node-page-header")).toHaveCount(0);
  await expectLines(page, ["Parent", "  Child renamed"]);
});

test("persists across reload, switches outlines and exports markdown", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Persisted note");
  await page.getByLabel("Outline title").click(); // blur commits + flushes save
  await waitForSavedRecord(page);

  await page.getByLabel("Outline title").fill("Renamed outline");
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText(
    "Renamed outline",
  );
  await page.getByLabel("Outline title").press("Tab"); // blur flushes index + doc
  await waitForIndexTitle(page, "Renamed outline");
  await waitForSavedRecord(page);

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByLabel("Outline title")).toHaveValue("Renamed outline");
  await expectLines(page, ["Persisted note"]);

  // New outline, switch back and forth
  await page.getByRole("button", { name: "+ New outline" }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("Untitled outline");
  await page.locator(".outline-empty").click();
  await page.keyboard.type("Second note");
  await page.getByLabel("Outline title").click();
  await waitForSavedRecord(page);

  await page.getByRole("button", { name: "Renamed outline", exact: true }).click();
  await expectLines(page, ["Persisted note"]);
  await page.getByRole("button", { name: "Untitled outline", exact: true }).click();
  await expectLines(page, ["Second note"]);

  // Export the current (second) outline as Markdown via download
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByLabel("Export outline").selectOption("markdown"),
  ]);
  expect(download.suggestedFilename()).toBe("Untitled outline.md");
  const content = fs.readFileSync((await download.path())!, "utf8");
  expect(content).toBe("- Second note\n");

  // Delete the second outline (two-step confirm) → falls back to the first
  await page.getByRole("button", { name: "Delete Untitled outline" }).click();
  await page.getByRole("button", { name: "Confirm delete Untitled outline" }).click();
  await expect(page.getByRole("complementary", { name: "Outlines" })).not.toContainText(
    "Untitled outline",
  );
  await expectLines(page, ["Persisted note"]);
  expect((await outlineLines(page)).length).toBe(1);
});
