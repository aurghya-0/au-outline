import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { openApp, startEmptyOutline } from "./helpers";

async function createRows(page: Page, texts: string[]): Promise<void> {
  await startEmptyOutline(page);
  for (let i = 0; i < texts.length; i++) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.type(texts[i]!);
  }
}

async function focusRow(page: Page, rowIndex: number) {
  const row = page.locator('[data-testid="outline-row"]').nth(rowIndex);
  await row.locator(".row-text-body, textarea.row-textarea").first().click();
  return row;
}

async function cycleProgress(page: Page, rowIndex: number, times: number): Promise<void> {
  const row = await focusRow(page, rowIndex);
  for (let i = 0; i < times; i++) await row.getByTestId("progress-chip").click();
}

async function cycleHorizon(page: Page, rowIndex: number, times: number): Promise<void> {
  const row = await focusRow(page, rowIndex);
  for (let i = 0; i < times; i++) await row.getByTestId("horizon-chip").click();
}

async function toggleCheckboxRow(page: Page, rowIndex: number, times: number): Promise<void> {
  await focusRow(page, rowIndex);
  for (let i = 0; i < times; i++) await page.keyboard.press("Control+Shift+Enter");
}

test("kanban groups rows by progress and horizon, moves cards and opens them", async ({ page }) => {
  await openApp(page);
  await createRows(page, ["Plain note", "Buy milk", "Write report", "Ship release"]);
  await toggleCheckboxRow(page, 1, 1);
  await cycleProgress(page, 2, 2); // Write report → TODO → DOING
  await cycleProgress(page, 3, 1); // Ship release → TODO
  await cycleHorizon(page, 3, 1); // Ship release → NOW

  await page.getByRole("tab", { name: "Kanban" }).click();
  const unset = page.getByTestId("kanban-column-unset");
  const todo = page.getByTestId("kanban-column-todo");
  const doing = page.getByTestId("kanban-column-doing");
  const done = page.getByTestId("kanban-column-done");
  await expect(unset.locator(".kanban-card-text")).toContainText(["Plain note", "Buy milk"]);
  await expect(todo.locator(".kanban-card-text")).toContainText("Ship release");
  await expect(doing.locator(".kanban-card-text")).toContainText("Write report");
  await expect(done.getByTestId("kanban-card")).toHaveCount(0);

  await todo
    .getByTestId("kanban-card")
    .filter({ hasText: "Ship release" })
    .dragTo(done);
  await expect(done.locator(".kanban-card-text")).toContainText("Ship release");
  await expect(todo.getByTestId("kanban-card")).toHaveCount(0);

  await page
    .getByRole("group", { name: "Kanban grouping" })
    .getByRole("button", { name: "Horizon", exact: true })
    .click();
  await expect(page.getByTestId("kanban-column-unset").locator(".kanban-card-text")).toContainText([
    "Plain note",
    "Buy milk",
    "Write report",
  ]);
  const now = page.getByTestId("kanban-column-now");
  await expect(now.locator(".kanban-card-text")).toContainText("Ship release");
  await expect(page.getByTestId("kanban-column-later").getByTestId("kanban-card")).toHaveCount(0);

  await now.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("tab", { name: "Outline" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("textarea.row-textarea")).toBeFocused();
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Ship release");
});

test("tasks list filters checkbox and status rows, toggles completion and opens a row", async ({
  page,
}) => {
  await openApp(page);
  await createRows(page, [
    "Buy milk",
    "Done thing",
    "Plain note",
    "Todo note",
    "Doing note",
    "Shared note",
  ]);
  await toggleCheckboxRow(page, 0, 1);
  await toggleCheckboxRow(page, 1, 2);
  await cycleProgress(page, 3, 1); // Todo note → TODO
  await cycleProgress(page, 4, 2); // Doing note → DOING
  await cycleHorizon(page, 5, 1); // Shared note → NOW

  await page.getByRole("tab", { name: "Tasks" }).click();
  const rows = page.getByTestId("task-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.locator(".task-row-text")).toContainText([
    "Buy milk",
    "Done thing",
    "Todo note",
    "Doing note",
    "Shared note",
  ]);
  const filter = page.getByRole("group", { name: "Task filter" });
  await expect(filter.getByRole("button", { name: /^All/ })).toContainText("5");
  await expect(filter.getByRole("button", { name: /^Open/ })).toContainText("4");
  await expect(filter.getByRole("button", { name: /^Done/ })).toContainText("1");

  await filter.getByRole("button", { name: /^Done/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.locator(".task-row-text")).toContainText("Done thing");
  await filter.getByRole("button", { name: /^Open/ }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "Done thing" })).toHaveCount(0);
  await filter.getByRole("button", { name: /^All/ }).click();

  const buy = rows.filter({ hasText: "Buy milk" });
  await buy.getByRole("checkbox").click();
  await expect(buy).toHaveClass(/is-done/);
  await expect(filter.getByRole("button", { name: /^Done/ })).toContainText("2");

  await rows.filter({ hasText: "Doing note" }).getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("tab", { name: "Outline" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("textarea.row-textarea")).toBeFocused();
  await expect(page.locator("textarea.row-textarea")).toHaveValue("Doing note");
});

test("mobile kanban and tasks views fit without page overflow and keep touch targets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await createRows(page, ["Mobile task", "Another task"]);
  await toggleCheckboxRow(page, 0, 1);
  const views = page.getByRole("tablist", { name: "Outline views" });
  const kanbanTab = views.getByRole("tab", { name: "Kanban" });
  const box = await kanbanTab.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  await kanbanTab.click();
  await expect(page.getByTestId("kanban-card")).toHaveCount(2);
  let metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);

  await views.getByRole("tab", { name: "Tasks" }).click();
  await expect(page.getByTestId("task-row")).toHaveCount(1);
  metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
});
