import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expectLines, openApp, startEmptyOutline } from "./helpers";

const searchInput = (page: Page) => page.getByRole("textbox", { name: "Search outline" });

async function buildSearchOutline(page: Page): Promise<void> {
  await startEmptyOutline(page);
  await page.keyboard.type("Alpha task");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child target");
  await page.keyboard.press("Tab"); // under Alpha
  await page.keyboard.press("Enter");
  await page.keyboard.type("Beta target");
  await page.keyboard.press("Shift+Tab"); // back to top level
  await expectLines(page, ["Alpha task", "  Child target", "Beta target"]);
  await page.getByRole("button", { name: "Collapse" }).first().click();
  await expectLines(page, ["Alpha task", "Beta target"]);
}

async function resultLines(page: Page): Promise<string[]> {
  return page.locator('[data-testid="search-result-row"]').evaluateAll((rows) =>
    rows.map((row) => {
      const depth = Number((row as HTMLElement).dataset.depth ?? "0");
      return "  ".repeat(depth) + (row.querySelector("button")?.textContent ?? "");
    }),
  );
}

test("Ctrl+F searches all rows, filters results, and Enter reveals and focuses the match", async ({
  page,
}) => {
  await openApp(page);
  await buildSearchOutline(page);

  await page.keyboard.press("Control+f");
  const input = searchInput(page);
  await expect(input).toBeFocused();
  await input.fill("target");
  await expect(page.locator(".search-count")).toHaveText("2 matches");
  await expect.poll(() => resultLines(page)).toEqual(["  Child target", "Beta target"]);
  await expect(page.locator('[data-testid="search-result-row"] mark').first()).toHaveText("target");

  // Enter jumps to the active result, expanding collapsed ancestors and restoring the caret.
  await input.press("Enter");
  await expect(input).toHaveCount(0);
  await expectLines(page, ["Alpha task", "  Child target", "Beta target"]);
  const editor = page.locator("textarea.row-textarea");
  await expect(editor).toHaveValue("Child target");
  expect(await editor.evaluate((el) => (el as HTMLTextAreaElement).selectionStart)).toBe(6);

  // Arrow selection in search and no-match state.
  await page.keyboard.press("Control+f");
  await searchInput(page).fill("beta");
  await expect(page.locator(".search-count")).toHaveText("1 match");
  await searchInput(page).press("ArrowDown");
  await searchInput(page).press("Enter");
  await expect(editor).toHaveValue("Beta target");
  expect(await editor.evaluate((el) => (el as HTMLTextAreaElement).selectionStart)).toBe(0);

  await page.keyboard.press("Control+f");
  await searchInput(page).fill("no-such-text");
  await expect(page.locator(".search-empty")).toContainText("No matches");
  await searchInput(page).press("Escape");
  await expect(searchInput(page)).toHaveCount(0);
  await expect(page.locator("textarea.row-textarea")).toBeFocused();
});

test("F1 and the ? button open shortcut help; Escape and Tab stay in the dialog", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.press("F1");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Ctrl/Cmd+F");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("textarea.row-textarea")).toBeFocused();

  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test("sync failures show a dismissible toast without blocking editing", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync settings" });
  await dialog.getByLabel("Sync server URL").fill("http://127.0.0.1:9");
  await dialog.getByLabel("Sync token").fill("test-token");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const toast = page.locator(".toast");
  await expect(toast).toContainText("Sync:", { timeout: 10_000 });
  await startEmptyOutline(page);
  await page.keyboard.type("still editable");
  await expectLines(page, ["still editable"]);

  await toast.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(toast).toHaveCount(0);
});

test("IME composition commits the composed text for Japanese, Chinese and Korean input", async ({
  page,
}) => {
  await openApp(page);
  await startEmptyOutline(page);
  const cdp = await page.context().newCDPSession(page);

  async function compose(preedit: string, committed: string): Promise<void> {
    await cdp.send("Input.imeSetComposition", {
      text: preedit,
      selectionStart: preedit.length,
      selectionEnd: preedit.length,
    });
    await cdp.send("Input.insertText", { text: committed });
  }

  await compose("にほん", "日本");
  await compose("nihao", "你好");
  await compose("hangul", "한글");
  const editor = page.locator("textarea.row-textarea");
  await expect(editor).toHaveValue("日本你好한글");

  await page.getByLabel("Outline title").click(); // blur commits + flushes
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
  await page.reload();
  await expectLines(page, ["日本你好한글"]);
});

test("controls have accessible names and dialogs trap keyboard focus", async ({ page }) => {
  await openApp(page);
  const unnamed = await page.locator("button").evaluateAll((buttons) =>
    buttons
      .filter((b) => {
        const label = b.getAttribute("aria-label") ?? b.textContent ?? "";
        return label.trim() === "";
      })
      .map((b) => b.outerHTML.slice(0, 80)),
  );
  expect(unnamed).toEqual([]);

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync settings" });
  await expect(dialog.getByLabel("Sync server URL")).toBeFocused();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settings" })).toBeFocused();
});

test("semantic highlighting renders on non-focused rows while editing", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  const firstText = "todo Buy milk 14:00 2026-12-28 Dec 27 !tomorrow 9am #doing";
  await page.keyboard.type(firstText);
  await page.keyboard.press("Enter");
  await page.keyboard.type("#done ship it");
  await page.keyboard.press("Enter");
  await page.keyboard.type("#todo focused row");
  await expect(page.locator("textarea.row-textarea")).toHaveValue("#todo focused row");

  const rows = page.locator('[data-testid="outline-row"]');
  const first = rows.nth(0);
  const second = rows.nth(1);
  const third = rows.nth(2);

  // Focused row stays a plain textarea (no spans) until blur.
  await expect(third.locator("textarea.row-textarea")).toHaveValue("#todo focused row");
  await expect(third.locator(".tok-todo")).toHaveCount(0);

  await expect(first.locator(".row-text")).toBeVisible();
  await expect(first.locator(".tok-todo")).toHaveText("todo");
  await expect(first.locator(".tok-time")).toHaveText(["14:00"]);
  await expect(first.locator(".tok-date")).toHaveText(["2026-12-28", "Dec 27"]);
  await expect(first.locator(".tok-reminder")).toHaveText(["!tomorrow 9am"]);
  await expect(first.locator(".tok-doing")).toHaveText(["#doing"]);
  expect(await first.locator(".row-text").textContent()).toBe(firstText);
  await expect(second.locator(".tok-done")).toHaveText(["#done"]);
  await expect(second.locator(".tok-status")).toHaveCount(1);
  const tokenStyle = await first.locator(".tok-date").first().evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, radius: style.borderRadius, display: style.display };
  });
  expect(tokenStyle.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(tokenStyle.radius).not.toBe("0px");
  expect(tokenStyle.display).toBe("inline-block");
  const boxes = await rows.evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }),
  );
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 1);
  }

  // Focusing another row blurs the third into highlighted text, while the first
  // row becomes a plain textarea with no token spans. Target the container so the
  // click never lands on a clickable inline token at different font metrics.
  await first.locator(".row-text").dispatchEvent("mousedown", { bubbles: true, button: 0 });
  await expect(first.locator("textarea.row-textarea")).toHaveValue(firstText);
  await expect(first.locator(".tok-todo")).toHaveCount(0);
  await expect(third.locator(".tok-todo")).toHaveText(["#todo"]);
});
