import { expect, test } from "./fixtures";
import {
  SYNC_API,
  TEST_PASSWORD,
  countStoredRecords,
  expectLines,
  loginOnHome,
  openApp,
  openHome,
  openSettings,
  startEmptyOutline,
} from "./helpers";

test("open sign-up creates an account, opens the app, and survives reload", async ({ page }) => {
  await openHome(page);
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Username").fill("new_reader");
  await page.getByLabel("Password", { exact: true }).fill("long-enough-pass");
  await page.getByLabel("Confirm password").fill("long-enough-pass");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await page.getByLabel("Outline title").waitFor({ timeout: 20_000 });
  await startEmptyOutline(page);
  await page.keyboard.type("Account note");
  await page.getByLabel("Outline title").fill("New account outline");
  await page.getByLabel("Outline title").click();
  await expectLines(page, ["Account note"]);

  await page.reload();
  await page.getByLabel("Outline title").waitFor({ timeout: 20_000 });
  await expect(page.getByLabel("Outline title")).toHaveValue("New account outline");
  await expectLines(page, ["Account note"]);

  const dialog = await openSettings(page);
  await expect(dialog.getByText(/Signed in as\s+new_reader/)).toBeVisible();
});

test("account settings rename, password change revokes desktop devices, and delete clears local data", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openApp(page);

  let dialog = await openSettings(page);
  await dialog.getByLabel("New username").fill("tester_renamed");
  await dialog.getByRole("button", { name: "Save username", exact: true }).click();
  await expect(dialog.getByText(/Signed in as\s+tester_renamed/)).toBeVisible();

  await dialog.getByLabel("Device name").fill("Account test laptop");
  await dialog.getByRole("button", { name: "Create device token", exact: true }).click();
  const token = (await dialog.getByTestId("device-token").textContent())?.trim() ?? "";
  expect(token).toMatch(/^auo_/);

  await dialog.getByLabel("Current password", { exact: true }).fill(TEST_PASSWORD);
  await dialog.getByLabel("New password", { exact: true }).fill("brand-new-password");
  await dialog.getByLabel("Confirm new password", { exact: true }).fill("brand-new-password");
  await dialog.getByRole("button", { name: "Change password", exact: true }).click();
  await expect(dialog.getByText(/Password changed/)).toBeVisible({ timeout: 20_000 });

  const revoked = await fetch(`${SYNC_API}/api/outlines`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(revoked.status).toBe(401);

  await dialog.getByRole("button", { name: "Back", exact: true }).click();
  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByRole("complementary", { name: "Outlines" })).toBeVisible();

  dialog = await openSettings(page);
  await dialog.getByLabel("Password to delete account").fill("brand-new-password");
  await dialog.getByRole("button", { name: "Delete account…", exact: true }).click();
  await dialog.getByRole("button", { name: "Delete account permanently", exact: true }).click();
  await expect(page.locator(".home-page")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel("Outline title")).toHaveCount(0);
  await expect.poll(() => countStoredRecords(page)).toBe(0);

  await page.getByLabel("Username").fill("tester_renamed");
  await page.getByLabel("Password", { exact: true }).fill("brand-new-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("invalid username or password");
  await context.close();
});

test("mobile web layout opens the outline drawer and closes it on selection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  const homeMetrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(homeMetrics.docWidth).toBeLessThanOrEqual(homeMetrics.innerWidth);
  await loginOnHome(page);

  const sidebar = page.getByRole("complementary", { name: "Outlines" });
  await expect(sidebar).toBeHidden();
  await page.getByRole("button", { name: "Outlines", exact: true }).click();
  await expect(sidebar).toBeVisible();
  await page.getByRole("button", { name: "+ New outline", exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.getByLabel("Outline title")).toHaveValue("Untitled outline");

  const metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
});
