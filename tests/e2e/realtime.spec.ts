import { expect, test } from "./fixtures";
import type { Browser, Page } from "@playwright/test";
import {
  configureSync,
  expectLines,
  openApp,
  outlineLines,
  serverDump,
  startEmptyOutline,
} from "./helpers";

async function openBothPages(browser: Browser) {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  await openApp(a);
  await a.getByLabel("Outline title").fill("Live shared");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Base row");
  await a.getByLabel("Outline title").click();
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await expectLines(a, ["Base row"]);

  await openApp(b);
  await configureSync(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /Live shared|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /Live shared|Synced outline/ }).first().click();
  await expect(b.getByLabel("Outline title")).toHaveValue("Live shared", { timeout: 15_000 });
  await expectLines(b, ["Base row"]);
  return { ctxA, ctxB, a, b };
}

test("typing on one client appears on the other without a manual sync", async ({ browser }) => {
  const { ctxA, ctxB, a, b } = await openBothPages(browser);
  await a.locator("textarea.row-textarea").click();
  await a.keyboard.press("End");
  await a.keyboard.type(" live edit");
  // No Sync now click: the debounced push + long-poll watcher should deliver it.
  await expectLines(b, ["Base row live edit"]);
  await ctxA.close();
  await ctxB.close();
});

test("offline and online edits merge and leave a recovery checkpoint", async ({ browser }) => {
  const { ctxA, ctxB, a, b } = await openBothPages(browser);
  const beforeOnline = (await serverDump()).updates.length;
  const aRow = a.locator("textarea.row-textarea");
  await aRow.click();
  await aRow.press("End");

  await ctxA.setOffline(true);
  await a.keyboard.type(" offline");
  // Blur commits the row buffer to the local store before reconnecting.
  await a.getByLabel("Outline title").click();
  await b.locator("textarea.row-textarea").click();
  await b.keyboard.press("End");
  await b.keyboard.type(" online");
  await b.getByLabel("Outline title").click();
  await b.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(async () => (await serverDump()).updates.length).toBeGreaterThan(beforeOnline);
  await expectLines(b, ["Base row online"]);
  await expect(a.getByTestId("sync-status")).toContainText(/offline|pending/i, { timeout: 10_000 });

  await ctxA.setOffline(false);
  await a.evaluate(() => window.dispatchEvent(new Event("online")));
  await a.getByRole("button", { name: "Sync now" }).click();
  await expectLineContains(a, "offline");
  await expectLineContains(a, "online");
  await expectLineContains(b, "offline");
  await expect.poll(() => outlineLines(a)).toEqual(await outlineLines(b));
  const toast = a.getByRole("alert").filter({ hasText: /Merged concurrent changes/ });
  await expect(toast).toBeVisible({ timeout: 10_000 });

  await a.getByRole("button", { name: "History" }).click();
  const history = a.getByRole("dialog", { name: "Outline history" });
  await expect(history.getByText("Before merging remote changes")).toBeVisible();
  await history.getByRole("button", { name: "Close" }).click();

  await ctxA.close();
  await ctxB.close();
});

async function expectLineContains(page: Page, text: string): Promise<void> {
  await expect.poll(() => outlineLines(page)).toEqual(expect.arrayContaining([expect.stringContaining(text)]));
}
