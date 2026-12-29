import { expect, test } from "./fixtures";
import { expectLines, openApp, startEmptyOutline } from "./helpers";

test("mobile toolbar keeps core actions and moves extras into actions menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const toolbar = page.getByRole("toolbar", { name: "Outline actions" });
  const search = toolbar.getByRole("button", { name: "Search all outlines" });
  const sync = toolbar.getByRole("button", { name: "Sync now" });
  const more = toolbar.getByRole("button", { name: "More actions" });
  for (const button of [search, sync, more]) {
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await expect(toolbar.getByRole("button", { name: "History" })).toBeHidden();
  await expect(toolbar.getByRole("button", { name: "Keyboard shortcuts" })).toBeHidden();
  await expect(toolbar.getByLabel("Export outline")).toBeHidden();
  await expect(toolbar.getByLabel("Import outline")).toBeHidden();

  await more.click();
  const menu = toolbar.locator(".web-more-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button", { name: "History" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Keyboard shortcuts" })).toBeVisible();
  await expect(menu.getByLabel("Export outline")).toBeVisible();
  await expect(menu.getByLabel("Import outline")).toBeVisible();
  await menu.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("dialog", { name: "Outline history" })).toBeVisible();

  await expect(page.getByText("Saved locally")).toHaveCount(0);
  await expect(page.locator(".web-status")).toHaveCount(0);
  const syncChip = page.locator(".web-sync-chip");
  await expect(syncChip).toBeVisible();
  const chipBox = await syncChip.boundingBox();
  expect(chipBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(chipBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  const metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
});

test("mobile tree uses narrow indents, readable text and stacked badges", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await startEmptyOutline(page);
  const rows: Array<[number, string]> = [
    [0, "Ongoing Projects"],
    [1, "UX Improvements"],
    [2, "Better deletion of multiple nodes at once."],
  ];
  let depth = 0;
  for (let i = 0; i < rows.length; i++) {
    const [target, text] = rows[i]!;
    if (i > 0) await page.keyboard.press("Enter");
    while (depth < target) {
      await page.keyboard.press("Tab");
      depth++;
    }
    await page.keyboard.type(text);
  }
  const pads = await page.locator('[data-testid="outline-row"]').evaluateAll((els) =>
    els.map((el) => Number.parseFloat(getComputedStyle(el).paddingLeft)),
  );
  expect(pads[1]! - pads[0]!).toBeGreaterThanOrEqual(12);
  expect(pads[1]! - pads[0]!).toBeLessThanOrEqual(16);
  expect(pads[2]! - pads[1]!).toBeGreaterThanOrEqual(12);
  expect(pads[2]! - pads[1]!).toBeLessThanOrEqual(16);

  const treeRows = page.locator('[data-testid="outline-row"]');
  await expect(treeRows.nth(0).locator(".triangle")).toBeVisible();
  const bulletBox = await treeRows.nth(0).locator(".bullet").boundingBox();
  const triangleBox = await treeRows.nth(0).locator(".triangle").boundingBox();
  expect(bulletBox?.width ?? 0).toBeGreaterThanOrEqual(32);
  expect(bulletBox?.height ?? 0).toBeGreaterThanOrEqual(32);
  expect(triangleBox?.width ?? 0).toBeGreaterThanOrEqual(32);
  await expect(treeRows.nth(0).locator(".drag-handle")).toBeHidden();
  await expect(treeRows.nth(0)).toHaveCSS("background-image", /linear-gradient/);

  await page
    .getByRole("toolbar", { name: "Node editing actions" })
    .getByRole("button", { name: /Progress: unset/ })
    .click();
  const status = treeRows.nth(2).locator(".row-status");
  await expect(status).toBeVisible();
  const geometry = await treeRows.nth(2).evaluate((row) => {
    const textRect = row.querySelector(".row-text, .row-edit")!.getBoundingClientRect();
    const statusRect = row.querySelector(".row-status")!.getBoundingClientRect();
    return { textBottom: textRect.bottom, statusTop: statusRect.top };
  });
  expect(geometry.statusTop).toBeGreaterThanOrEqual(geometry.textBottom - 1);

  await treeRows.nth(0).locator(".row-text-body").click();
  await expect(treeRows.nth(0).locator("textarea.row-textarea")).toHaveCSS("font-size", "16px");
  await expect(treeRows.nth(0).locator("textarea.row-textarea")).toHaveCSS("line-height", "22px");
  await expect(treeRows.nth(1).locator(".row-text")).toHaveCSS("font-size", "15px");
  await expect(treeRows.nth(1).locator(".row-text")).toHaveCSS("line-height", "22px");
});

test("mobile edit bar indents, moves, adds, statuses and deletes the focused row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("One");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Three");
  await expectLines(page, ["One", "Two", "Three"]);

  const bar = page.getByRole("toolbar", { name: "Node editing actions" });
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Indent node" }).click();
  await expectLines(page, ["One", "Two", "  Three"]);
  await bar.getByRole("button", { name: "Outdent node" }).click();
  await expectLines(page, ["One", "Two", "Three"]);
  await bar.getByRole("button", { name: "Move node up" }).click();
  await expectLines(page, ["One", "Three", "Two"]);
  await bar.getByRole("button", { name: "Move node down" }).click();
  await expectLines(page, ["One", "Two", "Three"]);

  await bar.getByRole("button", { name: "Add child node" }).click();
  await page.keyboard.type("Child");
  await expectLines(page, ["One", "Two", "Three", "  Child"]);
  await bar.getByRole("button", { name: /Progress: unset/ }).click();
  await expect(bar.getByRole("button", { name: /Progress: todo/ })).toBeVisible();
  await bar.getByRole("button", { name: /Horizon: unset/ }).click();
  await expect(bar.getByRole("button", { name: /Horizon: now/ })).toBeVisible();
  const row = page.locator('[data-testid="outline-row"]').nth(3);
  await expect(row.getByTestId("progress-chip")).toHaveAttribute("data-status", "todo");
  await expect(row.getByTestId("horizon-chip")).toHaveAttribute("data-status", "now");

  await bar.getByRole("button", { name: "Delete node" }).click();
  await expectLines(page, ["One", "Two", "Three"]);
  await expect(bar).toBeVisible();
});
