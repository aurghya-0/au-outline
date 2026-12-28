import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { dispatchClipboardCopy, expectLines, openApp, startEmptyOutline } from "./helpers";

async function rows(page: Page) {
  return page.locator('[data-testid="outline-row"]');
}

async function createRows(page: Page, texts: string[]): Promise<void> {
  await startEmptyOutline(page);
  for (let i = 0; i < texts.length; i++) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.type(texts[i]!);
  }
}

test("inline markdown renders rich text on non-focused rows while focused text stays raw", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);
  const raw =
    "**bold** *italic* ~~strike~~ `code` [site](https://example.com/a) <img src=x onerror=alert(1)>";
  await page.keyboard.type(raw);
  await page.keyboard.press("Enter");
  await page.keyboard.type("**tomorrow** #todo 9am [bad](javascript:alert(1))");
  const row1 = (await rows(page)).nth(0);
  const row2 = (await rows(page)).nth(1);

  // Second row is focused: raw markdown in its textarea, rich rendering on the first row.
  await expect(row2.locator("textarea")).toHaveValue(
    "**tomorrow** #todo 9am [bad](javascript:alert(1))",
  );
  await expect(row1.locator(".row-text strong")).toHaveText("bold");
  await expect(row1.locator(".row-text em")).toHaveText("italic");
  await expect(row1.locator(".row-text s")).toHaveText("strike");
  await expect(row1.locator(".row-text code")).toHaveText("code");
  const link = row1.locator(".row-text a");
  await expect(link).toHaveText("site");
  await expect(link).toHaveAttribute("href", "https://example.com/a");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(row1.locator("img")).toHaveCount(0);
  expect(await row1.locator(".row-text").textContent()).not.toContain("**");
  expect(await row1.locator(".row-text").textContent()).not.toContain("[site]");
  expect(await row1.locator(".row-text").textContent()).toContain("<img src=x onerror=alert(1)>");

  // Focusing the first row swaps it back to a raw textarea; rich text returns on blur.
  await row1.locator(".row-text strong").click({ position: { x: 2, y: 5 } });
  await expect(row1.locator("textarea")).toHaveValue(raw);
  await expect(row1.locator(".row-text")).toHaveCount(0);

  // Now the second row is non-focused: semantic highlighting composes inside bold,
  // todo words are plain text, and unsafe links stay literal text.
  await expect(row2.locator(".row-text strong .tok-date")).toHaveText(["tomorrow"]);
  await expect(row2.locator(".row-text .tok-status")).toHaveCount(0);
  await expect(row2.locator(".row-text .tok-time")).toHaveText(["9am"]);
  await expect(row2.locator(".row-text a")).toHaveCount(0);
  expect(await row2.locator(".row-text").textContent()).toContain("#todo");
  expect(await row2.locator(".row-text").textContent()).toContain("[bad](javascript:alert(1))");
});

test("checkbox tasks toggle by click and shortcut, undo, and persist across reload", async ({
  page,
}) => {
  await openApp(page);
  await createRows(page, ["[ ] Alpha task", "[ ] Beta task"]);
  const row1 = (await rows(page)).nth(0);
  const row2 = (await rows(page)).nth(1);

  // Unchecked rows render a real checkbox while idle, and the focused row keeps
  // its checkbox visible while editing only the task body.
  await expect(row1.getByRole("checkbox", { name: "Mark task complete" })).not.toBeChecked();
  await expect(row1.locator(".row-text")).not.toHaveClass(/is-complete/);
  await row1.getByRole("checkbox", { name: "Mark task complete" }).click();
  await expect(row1.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect(row1.locator(".row-text")).toHaveClass(/is-complete/);

  // Focused second row: checkbox is visible beside the textarea; shortcut toggles
  // it without changing the editable body, and undo/redo restores it.
  await expect(row2.locator("textarea")).toHaveValue("Beta task");
  await expect(row2.getByRole("checkbox", { name: "Mark task complete" })).toBeVisible();
  await page.keyboard.press("Control+Shift+Enter");
  await expect(row2.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect(row2.locator("textarea")).toHaveValue("Beta task");
  await page.keyboard.press("Control+z");
  await expect(row2.getByRole("checkbox", { name: "Mark task complete" })).not.toBeChecked();
  await page.keyboard.press("Control+Shift+z");
  await expect(row2.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  const reloaded1 = (await rows(page)).nth(0);
  const reloaded2 = (await rows(page)).nth(1);
  // The first row auto-focuses after reload and still shows its checked box while
  // editing; the second row shows its persisted checkbox too.
  await expect(reloaded1.locator("textarea")).toHaveValue("Alpha task");
  await expect(reloaded1.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect(reloaded2.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();

  // Moving focus leaves the first row as an idle completed row.
  await reloaded2.locator(".row-text-body").click();
  await expect(reloaded1.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect(reloaded1.locator(".row-text")).toHaveClass(/is-complete/);
});

test("pressing Enter on a checkbox row continues with an unchecked checkbox row", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("[ ] First task");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("First task");
  await page.keyboard.press("Enter");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("");
  await expect(page.getByRole("checkbox", { name: "Mark task complete" })).toHaveCount(2);
  await page.keyboard.type("Second task");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Third task");
  await expectLines(page, ["[ ] First task", "[ ] Second task", "[ ] Third task"]);

  // A checked row also continues with a fresh unchecked task.
  const firstRow = (await rows(page)).nth(0);
  await firstRow.getByRole("checkbox", { name: "Mark task complete" }).click();
  await expect(firstRow.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expectLines(page, ["[x] First task", "[ ] Second task", "[ ] Third task"]);
});

test("checkbox rows preserve their marker when editing an inline date token", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["[ ] Call !tomorrow 9am", "Other"]);
  const row1 = (await rows(page)).nth(0);
  await expect(row1.getByRole("checkbox", { name: "Mark task complete" })).not.toBeChecked();
  await row1.locator(".tok-reminder").click();
  const dialog = page.getByRole("dialog", { name: "Edit date and time" });
  await dialog.getByLabel("Date").fill("2027-01-15");
  await dialog.getByLabel("Time").fill("14:30");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row1.locator(".tok-reminder")).toHaveText("!2027-01-15 14:30");
  await row1.locator(".row-text-body").click();
  await expect(row1.locator("textarea")).toHaveValue("Call !2027-01-15 14:30");
  await expect(row1.getByRole("checkbox", { name: "Mark task complete" })).toBeVisible();
});

test("typing a task marker converts live and page-title checkboxes stay visible while editing", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("[ ] Live task");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Live task");
  await expect(page.getByRole("checkbox", { name: "Mark task complete" })).toBeVisible();
  await page.getByRole("checkbox", { name: "Mark task complete" }).click();
  await expect(page.getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Live task");

  await page.getByRole("button", { name: "Open node page" }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Live task");
  await page.getByRole("checkbox", { name: "Mark task incomplete" }).click();
  await expect(page.getByRole("checkbox", { name: "Mark task complete" })).not.toBeChecked();
  await expect(page.getByLabel("Page title")).toHaveValue("Live task");
});

test("multi-row selection supports bulk indent, outdent, move and delete with one undo", async ({
  page,
}) => {
  await openApp(page);
  await createRows(page, ["A", "B", "C", "D"]);
  await page.keyboard.press("Shift+ArrowUp");
  await expect(page.locator(".row.selected")).toHaveCount(2);
  await expect(page.locator('.row[data-selected="true"]')).toHaveCount(2);

  await page.keyboard.press("Tab");
  await expectLines(page, ["A", "B", "  C", "  D"]);
  await expect(page.locator(".row.selected")).toHaveCount(2);

  await page.keyboard.press("Shift+Tab");
  await expectLines(page, ["A", "B", "C", "D"]);
  await page.keyboard.press("Control+z");
  await expectLines(page, ["A", "B", "  C", "  D"]);
  await page.keyboard.press("Control+Shift+z");
  await expectLines(page, ["A", "B", "C", "D"]);
  // Undo/redo clears selection; reselect C,D from the focused D row.
  await page.keyboard.press("Shift+ArrowUp");
  const copied = await dispatchClipboardCopy(page, "copy");
  expect(copied.prevented).toBe(true);
  expect(copied.data.plain).toBe("- C\n- D");

  // Move the selected C,D block above B.
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expectLines(page, ["A", "C", "D", "B"]);
  await page.keyboard.press("Control+Shift+Backspace");
  await expectLines(page, ["A", "B"]);
  await expect(page.locator(".row.selected")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expectLines(page, ["A", "C", "D", "B"]);
});

test("shift-click selects a range and Ctrl+Shift+Enter toggles checkboxes for the range", async ({
  page,
}) => {
  await openApp(page);
  await createRows(page, ["[ ] One", "[ ] Two", "[ ] Three"]);
  // Click the first row without shift, then shift-click the last row.
  const rowList = await rows(page);
  await rowList.nth(0).locator(".row-text-body").click();
  await rowList.nth(2).locator(".row-text-body").click({ modifiers: ["Shift"] });
  await expect(page.locator(".row.selected")).toHaveCount(3);
  await page.keyboard.press("Control+Shift+Enter");
  await expect((await rows(page)).nth(0).getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect((await rows(page)).nth(1).getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect((await rows(page)).nth(2).getByRole("checkbox", { name: "Mark task incomplete" })).toBeChecked();
  await expect((await rows(page)).nth(2).locator("textarea")).toHaveValue("Three");
});

test("drag-and-drop moves a row inside another row with undo", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["A", "B", "C", "D"]);
  await expectLines(page, ["A", "B", "C", "D"]);
  const rowList = await rows(page);
  const sourceHandle = rowList.nth(3).locator(".drag-handle");
  const target = rowList.nth(1);
  await sourceHandle.dragTo(target);
  await expectLines(page, ["A", "B", "  D", "C"]);
  await page.keyboard.press("Control+z");
  await expectLines(page, ["A", "B", "C", "D"]);
});

test("imports Markdown as a new outline and appends an OPML outline at root", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("Existing");

  const rtl = page.getByLabel("Import outline");
  page.once("filechooser", async (chooser) => {
    await chooser.setFiles({
      name: "Notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Project\n- Task 1\n  - Sub\n- Task 2\n"),
    });
  });
  await rtl.selectOption("new");
  await expect(page.getByLabel("Outline title")).toHaveValue("Notes");
  await expectLines(page, ["Project", "  Task 1", "    Sub", "  Task 2"]);
  const sidebar = page.getByRole("complementary", { name: "Outlines" });
  await expect(sidebar.getByRole("button", { name: "Notes", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "My outline", exact: true })).toBeVisible();

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByLabel("Outline title")).toHaveValue("Notes");
  await expectLines(page, ["Project", "  Task 1", "    Sub", "  Task 2"]);

  page.once("filechooser", async (chooser) => {
    await chooser.setFiles({
      name: "extra.opml",
      mimeType: "text/xml",
      buffer: Buffer.from(
        `<opml version="2.0"><body><outline text="Imported"><outline text="Child"/></outline></body></opml>`,
      ),
    });
  });
  await page.getByLabel("Import outline").selectOption("append");
  await expectLines(page, ["Project", "  Task 1", "    Sub", "  Task 2", "Imported", "  Child"]);

  // Invalid/empty input surfaces a toast instead of failing silently.
  page.once("filechooser", async (chooser) => {
    await chooser.setFiles({
      name: "empty.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("   \n"),
    });
  });
  await page.getByLabel("Import outline").selectOption("new");
  await expect(page.getByRole("alert").filter({ hasText: /Import failed/ })).toBeVisible();
  await expect(page.getByLabel("Outline title")).toHaveValue("Notes");
});

test("clicking a reminder pill opens the date/time editor and replaces the token", async ({
  page,
}) => {
  await openApp(page);
  await createRows(page, ["Call !tomorrow 9am", "Second"]);
  const row1 = (await rows(page)).nth(0);
  await row1.locator(".tok-reminder").click();
  const dialog = page.getByRole("dialog", { name: "Edit date and time" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Date").fill("2027-01-15");
  await dialog.getByLabel("Time").fill("14:30");
  await expect(dialog.getByRole("checkbox", { name: /Reminder/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog).toHaveCount(0);
  await expectLines(page, ["Call !2027-01-15 14:30", "Second"]);
  await expect(row1.locator(".tok-reminder")).toHaveText("!2027-01-15 14:30");

  // Plain date pill editing can also drop the reminder marker and edit in place.
  await row1.locator(".row-text").click({ position: { x: 4, y: 5 } });
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Deadline 2027-02-01");
  await row1.locator(".row-text").click({ position: { x: 4, y: 5 } });
  const dateRow = (await rows(page)).nth(1);
  await dateRow.locator(".tok-date").click();
  const dateDialog = page.getByRole("dialog", { name: "Edit date and time" });
  await dateDialog.getByLabel("Date").fill("2027-02-03");
  await dateDialog.getByLabel("Time").fill("08:15");
  await dateDialog.getByRole("button", { name: "Apply" }).click();
  await expectLines(page, ["Call !2027-01-15 14:30", "Deadline 2027-02-03 08:15", "Second"]);
});

test("reminder notification fires a toast when the scheduled time arrives", async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 11, 27, 9, 59, 55) });
  await openApp(page);
  await createRows(page, ["Ping !2026-12-27 10:00"]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Other");
  await page.clock.fastForward(15_000);
  await expect(page.getByRole("alert").filter({ hasText: "Reminder: Ping !2026-12-27 10:00" })).toBeVisible({
    timeout: 10_000,
  });
});
