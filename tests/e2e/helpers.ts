import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

export async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Outline title").waitFor();
}

export function outlineLines(page: Page): Promise<string[]> {
  return page.locator('[data-testid="outline-row"]').evaluateAll((rows) =>
    rows.map((r) => {
      const depth = Number((r as HTMLElement).dataset.depth ?? "0");
      const ta = r.querySelector("textarea") as HTMLTextAreaElement | null;
      const raw = ta ? ta.value : (r.querySelector(".row-text")?.textContent ?? "");
      const checkbox = r.querySelector(".task-checkbox");
      const text = checkbox
        ? `[${checkbox.classList.contains("checked") ? "x" : " "}] ${raw}`
        : raw;
      return "  ".repeat(depth) + text;
    }),
  );
}

export async function expectLines(page: Page, expected: string[]): Promise<void> {
  await expect.poll(() => outlineLines(page)).toEqual(expected);
}

export async function startEmptyOutline(page: Page): Promise<void> {
  await page.locator(".outline-empty").click();
  await page.locator("textarea.row-textarea").waitFor();
}

export async function dispatchPaste(
  page: Page,
  data: Record<string, string>,
): Promise<void> {
  await page.evaluate((payload) => {
    const el = document.querySelector("textarea.row-textarea");
    if (!el) throw new Error("no focused textarea");
    const dt = new DataTransfer();
    for (const [type, value] of Object.entries(payload)) dt.setData(type, value);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  }, data);
}

export async function dispatchClipboardCopy(
  page: Page,
  type: "copy" | "cut",
): Promise<{ prevented: boolean; data: Record<string, string> }> {
  return page.evaluate((kind) => {
    const el = document.querySelector("textarea.row-textarea");
    if (!el) throw new Error("no focused textarea");
    const dt = new DataTransfer();
    const ev = new ClipboardEvent(kind, {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(ev);
    return {
      prevented: ev.defaultPrevented,
      data: {
        subtree: dt.getData("application/x-au-outline-subtree"),
        plain: dt.getData("text/plain"),
      },
    };
  }, type);
}

export async function focusRowByText(page: Page, text: string): Promise<void> {
  await page
    .locator(".row-text", { hasText: new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) })
    .click();
  const value = await page.locator("textarea.row-textarea").inputValue();
  expect(value).toBe(text);
}
