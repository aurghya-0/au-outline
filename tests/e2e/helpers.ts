import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

export const SYNC_API = "http://127.0.0.1:8787";
export const WEB_ORIGIN = "http://localhost:4173";
export const TEST_USER = "tester";
export const TEST_PASSWORD = "test-password";

export interface ServerDump {
  outlines: Array<{ id: string; userId: string; cursor: number; deletedAt: number | null }>;
  updates: Array<{ outlineId: string; cursor: number; sha256: string; size: number }>;
  snapshots: Array<{ outlineId: string; cursor: number; sha256: string; size: number }>;
  blobs: Record<string, string>;
}

export async function resetSyncServer(): Promise<void> {
  const res = await fetch(`${SYNC_API}/__reset`, { method: "POST" });
  if (!res.ok) throw new Error(`sync reset failed: HTTP ${res.status}`);
}

export async function serverDump(): Promise<ServerDump> {
  const res = await fetch(`${SYNC_API}/__dump`);
  if (!res.ok) throw new Error(`sync dump failed: HTTP ${res.status}`);
  return (await res.json()) as ServerDump;
}

export async function loginViaApi(
  page: Page,
  username = TEST_USER,
  password = TEST_PASSWORD,
): Promise<void> {
  const res = await page.request.post(`${WEB_ORIGIN}/api/auth/login`, {
    data: { username, password },
  });
  if (!res.ok()) throw new Error(`login failed: HTTP ${res.status()}`);
}

export async function openHome(page: Page): Promise<void> {
  await page.goto("/");
  await page.locator(".home-page").waitFor();
}

export async function loginOnHome(
  page: Page,
  username = TEST_USER,
  password = TEST_PASSWORD,
): Promise<void> {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Outline title").waitFor({ timeout: 15_000 });
}

/** Open the authenticated web app; the sync server is reset before each test. */
export async function openApp(page: Page): Promise<void> {
  await loginViaApi(page);
  await page.goto("/");
  await page.getByLabel("Outline title").waitFor({ timeout: 15_000 });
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

export async function openSettings(page: Page): Promise<Locator> {
  const direct = page.getByRole("button", { name: "Settings" });
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
  } else {
    await page.locator(".web-header").getByRole("button", { name: "More actions" }).click();
    await page
      .locator(".web-mobile-more-menu")
      .getByRole("button", { name: "Settings" })
      .click();
  }
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.waitFor();
  return dialog;
}

/** The web app signs in before opening; confirm sync is active. */
export async function configureSync(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Sync now" })).toBeEnabled({ timeout: 15_000 });
}

export async function readStoredIndex(
  page: Page,
): Promise<{ outlines: Array<{ id: string; title: string }>; lastOpenedId: string | null; hiddenRemoteIds?: string[] }> {
  const raw = await page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const req = indexedDB.open("au-outline-web");
        req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("meta", "readonly");
          const get = tx.objectStore("meta").get("index");
          get.onerror = () => reject(get.error ?? new Error("index read failed"));
          get.onsuccess = () => {
            resolve(typeof get.result === "string" ? get.result : null);
            db.close();
          };
        };
      }),
  );
  if (!raw) throw new Error("stored index not found");
  return JSON.parse(raw) as {
    outlines: Array<{ id: string; title: string }>;
    lastOpenedId: string | null;
    hiddenRemoteIds?: string[];
  };
}

export async function countStoredRecords(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open("au-outline-web");
        req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("records", "readonly");
          const count = tx.objectStore("records").count();
          count.onerror = () => reject(count.error ?? new Error("record count failed"));
          count.onsuccess = () => {
            resolve(count.result);
            db.close();
          };
        };
      }),
  );
}

export async function readStoredSettings(page: Page): Promise<string> {
  const raw = await page.evaluate(
    () =>
      new Promise<string | null>((resolve, reject) => {
        const req = indexedDB.open("au-outline-web");
        req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("meta", "readonly");
          const get = tx.objectStore("meta").get("settings");
          get.onerror = () => reject(get.error ?? new Error("settings read failed"));
          get.onsuccess = () => {
            resolve(typeof get.result === "string" ? get.result : null);
            db.close();
          };
        };
      }),
  );
  return raw ?? "";
}

export async function dispatchPaste(page: Page, data: Record<string, string>): Promise<void> {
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
