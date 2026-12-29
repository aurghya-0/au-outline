import { expect, test } from "./fixtures";
import type { Browser, Page } from "@playwright/test";
import {
  WEB_ORIGIN,
  configureSync,
  expectLines,
  openApp,
  outlineLines,
  startEmptyOutline,
} from "./helpers";

async function createBob(browser: Browser) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const res = await page.request.post(`${WEB_ORIGIN}/api/auth/signup`, {
    data: { username: "bob", password: "bob-password-1" },
  });
  if (!res.ok()) throw new Error(`bob signup failed: HTTP ${res.status()}`);
  await page.goto("/");
  await page.getByLabel("Outline title").waitFor({ timeout: 15_000 });
  await configureSync(page);
  return { ctx, page };
}

async function seedSharedOutline(page: Page): Promise<void> {
  await openApp(page);
  await page.getByLabel("Outline title").fill("Shared doc");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Alpha");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Beta");
  await page.getByLabel("Outline title").click();
  await configureSync(page);
  await expect(page.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await expectLines(page, ["Alpha", "Beta"]);
}

async function shareWithBob(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Share outline" }).click();
  const dialog = page.getByRole("dialog", { name: "Share outline" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Username to share with").fill("bob");
  await dialog.getByRole("button", { name: "Add member" }).click();
  await expect(dialog.getByRole("list", { name: "Outline members" })).toContainText("bob");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

test("shared outline: live presence, simultaneous edits, viewer mode and leaving", async ({
  browser,
}) => {
  const ctxA = await browser.newContext();
  const pageA = await ctxA.newPage();
  await seedSharedOutline(pageA);
  const { ctx: ctxB, page: pageB } = await createBob(browser);
  await shareWithBob(pageA);
  await pageB.evaluate(() => window.dispatchEvent(new Event("focus")));
  const sidebarB = pageB.getByRole("complementary", { name: "Outlines" });
  const sharedButton = sidebarB.getByRole("button", { name: /Synced outline|Shared doc/ }).first();
  await expect(sharedButton).toBeVisible({ timeout: 15_000 });
  await sharedButton.click();
  await expect(pageB.getByLabel("Outline title")).toHaveValue("Shared doc", { timeout: 15_000 });
  await expectLines(pageB, ["Alpha", "Beta"]);
  await expect(sidebarB).toContainText("Shared");

  // Alice selects Alpha; Bob sees Alice's row badge and remote caret.
  await pageA.locator(".row", { hasText: "Alpha" }).locator(".row-text").click();
  const alphaRowB = pageB.locator('[data-testid="outline-row"]').filter({ hasText: "Alpha" });
  await expect(alphaRowB.locator(".row-peer-badge")).toContainText("tester", { timeout: 10_000 });
  await expect(
    alphaRowB.locator(".remote-caret-rect, .remote-caret-inline").first(),
  ).toBeVisible({ timeout: 10_000 });

  // Bob selects Beta; Alice sees Bob's presence.
  await pageB.locator(".row", { hasText: "Beta" }).locator(".row-text").click();
  const betaRowA = pageA.locator('[data-testid="outline-row"]').filter({ hasText: "Beta" });
  await expect(betaRowA.locator(".row-peer-badge")).toContainText("bob", { timeout: 10_000 });
  await expect(
    betaRowA.locator(".remote-caret-rect, .remote-caret-inline").first(),
  ).toBeVisible({ timeout: 10_000 });

  // Simultaneous edits on different rows converge without manual sync.
  await pageA.locator("textarea.row-textarea").press("End");
  await pageA.keyboard.type(" +A");
  await pageB.locator("textarea.row-textarea").press("End");
  await pageB.keyboard.type(" +B");
  await expectLines(pageA, ["Alpha +A", "Beta +B"]);
  await expectLines(pageB, ["Alpha +A", "Beta +B"]);

  // Owner demotes Bob to viewer: live role push makes Bob read-only.
  await pageA.getByRole("button", { name: "Share outline" }).click();
  const dialog = pageA.getByRole("dialog", { name: "Share outline" });
  await expect(dialog.getByLabel("Role for bob")).toBeVisible({ timeout: 10_000 });
  await dialog.getByLabel("Role for bob").selectOption("viewer");
  await expect(dialog.getByLabel("Role for bob")).toHaveValue("viewer");
  await dialog.getByRole("button", { name: "Done" }).click();

  await expect(pageB.locator(".readonly-banner")).toBeVisible({ timeout: 10_000 });
  await expect(sidebarB).toContainText("View");
  const bobTextarea = pageB.locator("textarea.row-textarea");
  await expect(bobTextarea).toHaveAttribute("readonly", "");
  await bobTextarea.click();
  await pageB.keyboard.type(" nope");
  await pageB.keyboard.press("Enter");
  await pageB.waitForTimeout(400);
  expect(await outlineLines(pageB)).toEqual(["Alpha +A", "Beta +B"]);

  // Viewer can leave; the shared outline disappears for Bob but remains for Alice.
  const leaveButton = sidebarB.getByRole("button", { name: /Leave Shared doc/ });
  await leaveButton.click();
  await sidebarB.getByRole("button", { name: /Confirm leave Shared doc/ }).click();
  await expect(sidebarB.getByRole("button", { name: /Shared doc|Synced outline/ })).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(pageB.getByLabel("Outline title")).not.toHaveValue("Shared doc");
  await expectLines(pageA, ["Alpha +A", "Beta +B"]);

  await ctxA.close();
  await ctxB.close();
});
