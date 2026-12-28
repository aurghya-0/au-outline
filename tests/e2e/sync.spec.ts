import { expect, test } from "@playwright/test";
import {
  configureSync,
  expectLines,
  openApp,
  outlineLines,
  resetSyncServer,
  startEmptyOutline,
} from "./helpers";

test("two app profiles converge in both directions through the first-party sync server", async ({
  browser,
}) => {
  await resetSyncServer();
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

  // Session survives reload via HttpOnly cookie; no sync token is stored in page JS.
  await a.reload();
  await a.getByLabel("Outline title").waitFor();
  await expectLines(a, ["From A + B"]);
  await a.getByRole("button", { name: "Settings" }).click();
  const dialog = a.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByText("Signed in as tester")).toBeVisible({ timeout: 10_000 });
  expect(await a.evaluate(() => localStorage.getItem("au-outline:token"))).toBeNull();

  await contextA.close();
  await contextB.close();
});
