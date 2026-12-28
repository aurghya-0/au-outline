import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { expectLines, openApp, outlineLines, startEmptyOutline } from "./helpers";

const SYNC_URL = "http://127.0.0.1:8787";
const SYNC_TOKEN = "test-token";

async function configureSync(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync settings" });
  await dialog.waitFor();
  await dialog.getByLabel("Sync server URL").fill(SYNC_URL);
  await dialog.getByLabel("Sync token").fill(SYNC_TOKEN);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}

test("two app profiles converge in both directions through the sync Worker API", async ({
  browser,
}) => {
  await fetch(`${SYNC_URL}/__reset`, { method: "POST" });
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const a = await contextA.newPage();
  const b = await contextB.newPage();

  await openApp(a);
  await a.getByLabel("Outline title").fill("Outline A");
  await a.getByLabel("Outline title").press("Tab"); // commit title + flush
  await startEmptyOutline(a);
  await a.keyboard.type("From A");
  await a.getByLabel("Outline title").click(); // blur row: commit text + flush local
  await expectLines(a, ["From A"]);

  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  // Profile B starts with its own local outline, then discovers A's on the server.
  await openApp(b);
  await configureSync(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /Outline A|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /Outline A|Synced outline/ }).first().click();
  await expectLines(b, ["From A"]);
  await expect(b.getByLabel("Outline title")).toHaveValue("Outline A");

  // B edits and pushes; A pulls manually. The first row of a freshly pulled
  // outline is auto-focused, so edit through the active textarea.
  await b.locator("textarea.row-textarea").click();
  await b.keyboard.press("End");
  await b.keyboard.type(" + B");
  await b.getByLabel("Outline title").click();
  await expectLines(b, ["From A + B"]);
  await b.getByRole("button", { name: "Sync now" }).click();
  await expect(b.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  await a.getByRole("button", { name: "Sync now" }).click();
  await expect.poll(() => outlineLines(a), { timeout: 10_000 }).toEqual(["From A + B"]);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/);

  expect(await outlineLines(b)).toEqual(await outlineLines(a));

  // Settings survive a reload; token stays hidden in the password field.
  await a.reload();
  await a.getByLabel("Outline title").waitFor();
  await expectLines(a, ["From A + B"]);
  await a.getByRole("button", { name: "Settings" }).click();
  const dialog = a.getByRole("dialog", { name: "Sync settings" });
  await expect(dialog.getByLabel("Sync server URL")).toHaveValue(SYNC_URL);
  await expect(dialog.getByLabel("Sync token")).toHaveValue("");
  await expect(dialog).toContainText("A token is saved");

  await contextA.close();
  await contextB.close();
});
