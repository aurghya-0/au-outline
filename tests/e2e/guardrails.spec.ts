import { expect, test } from "@playwright/test";
import {
  configureSync,
  expectLines,
  openApp,
  resetSyncServer,
  startEmptyOutline,
} from "./helpers";

test("failed web sign-in shows an error without storing any sync token", async ({ page }) => {
  await openApp(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByLabel("Username").fill("tester");
  await dialog.getByLabel("Password").fill("wrong-password");
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("invalid username or password");
  await expect(dialog).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("au-outline:token"))).toBeNull();
  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByTestId("sync-status")).toHaveText(/Sign in required/);
});

test("deleting a synced outline hides it locally and Sync now does not re-add it", async ({
  browser,
}) => {
  await resetSyncServer();
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  await openApp(a);
  await a.getByLabel("Outline title").fill("Shared");
  await a.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(a);
  await a.keyboard.type("Server copy");
  await a.getByLabel("Outline title").click();
  await configureSync(a);
  await expect(a.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  await openApp(b);
  await configureSync(b);
  const sidebarB = b.getByRole("complementary", { name: "Outlines" });
  await expect(sidebarB.getByRole("button", { name: /Shared|Synced outline/ }).first()).toBeVisible({
    timeout: 15_000,
  });
  await sidebarB.getByRole("button", { name: /Shared|Synced outline/ }).first().click();
  await expect(b.getByLabel("Outline title")).toHaveValue("Shared", { timeout: 15_000 });

  await b.getByRole("button", { name: "Delete Shared" }).click();
  await b.getByRole("button", { name: "Confirm delete Shared" }).click();
  await expect(sidebarB).not.toContainText("Shared");
  await expect(sidebarB).not.toContainText("Synced outline");

  await b.getByRole("button", { name: "Sync now" }).click();
  await expect(b.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });
  await b.waitForTimeout(400);
  await expect(sidebarB).not.toContainText("Synced outline");
  await expect(sidebarB).not.toContainText("Shared");

  await b.reload();
  await b.getByLabel("Outline title").waitFor();
  await expect(sidebarB).not.toContainText("Synced outline");
  await expect(sidebarB).not.toContainText("Shared");

  // The other device still has its copy.
  await expectLines(a, ["Server copy"]);
  await ctxA.close();
  await ctxB.close();
});

test("narrow window does not overflow horizontally", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 320 });
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("A fairly long row that should wrap instead of widening the page");
  const titleInput = page.getByRole("textbox", { name: "Outline title" });
  await titleInput.fill("A reasonably long outline title");
  await titleInput.press("Enter");
  const metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    topbar: [...document.querySelectorAll(".topbar > *")].map((el) => {
      const r = el.getBoundingClientRect();
      return { tag: el.tagName, text: (el.textContent ?? "").trim().slice(0, 12), left: r.left, right: r.right, width: r.width };
    }),
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
  for (const el of metrics.topbar) {
    expect(el.left, JSON.stringify(el)).toBeGreaterThanOrEqual(0);
    expect(el.right, JSON.stringify(el)).toBeLessThanOrEqual(metrics.innerWidth);
    expect(el.width, JSON.stringify(el)).toBeGreaterThan(0);
  }
});

test("typing a title then clicking another outline keeps both titles", async ({ page }) => {
  await openApp(page);
  await startEmptyOutline(page);
  await page.keyboard.type("One body");
  await page.getByRole("button", { name: "+ New outline" }).click();
  await page.getByLabel("Outline title").fill("Second");
  await page.getByLabel("Outline title").press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Two body");
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  const sidebar = page.getByRole("complementary", { name: "Outlines" });
  await expect(sidebar).toContainText("My outline");
  await expect(sidebar).toContainText("Second");
  await expect(page.getByLabel("Outline title")).toHaveValue("Second");
  await sidebar.getByRole("button", { name: "My outline", exact: true }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("My outline");
  await expectLines(page, ["One body"]);
  await sidebar.getByRole("button", { name: "Second", exact: true }).click();
  await expect(page.getByLabel("Outline title")).toHaveValue("Second");
  await expectLines(page, ["Two body"]);
});
