import { expect, test } from "./fixtures";
import { openApp, openSettings, SYNC_API, TEST_USER, WEB_ORIGIN } from "./helpers";

test("superadmin sees storage insights and can change user role and access", async ({
  page,
  request,
}) => {
  const signup = await request.post(`${SYNC_API}/api/auth/signup`, {
    data: { username: "alice", password: "alice-password-1" },
  });
  expect(signup.ok()).toBeTruthy();

  await openApp(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Admin", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Admin", exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Users", exact: true })).toBeVisible();
  await expect(dialog.getByText("Logical storage")).toBeVisible();
  await expect(dialog.getByText("Per-user storage is logical bytes", { exact: false })).toBeVisible();

  const aliceRow = dialog.locator("tbody tr", { hasText: "alice" });
  await expect(aliceRow).toBeVisible();
  await expect(dialog.locator("tbody tr", { hasText: TEST_USER })).toContainText("you");

  await aliceRow.getByLabel("Role for alice", { exact: true }).selectOption("admin");
  await aliceRow.getByRole("button", { name: "Save role for alice" }).click();
  await expect(dialog.locator(".admin-message")).toContainText("alice is now admin");
  await expect(aliceRow.getByLabel("Role for alice", { exact: true })).toHaveValue("admin");

  await aliceRow.getByRole("button", { name: "Disable alice" }).click();
  await aliceRow.getByRole("button", { name: "Confirm disable alice" }).click();
  await expect(dialog.locator(".admin-message")).toContainText("alice disabled");
  await expect(aliceRow.getByText("Disabled", { exact: true })).toBeVisible();

  await aliceRow.getByRole("button", { name: "Enable alice" }).click();
  await expect(dialog.locator(".admin-message")).toContainText("alice enabled");
  await expect(aliceRow.getByText("Disabled", { exact: true })).toHaveCount(0);

  const testerRow = dialog.locator("tbody tr", { hasText: TEST_USER });
  await expect(testerRow.getByRole("button", { name: `Disable ${TEST_USER}` })).toHaveCount(0);
});

test("normal web user does not see the Admin section", async ({ page }) => {
  const signup = await page.request.post(`${WEB_ORIGIN}/api/auth/signup`, {
    data: { username: "regular_admin_check", password: "regular-password-1" },
  });
  expect(signup.ok()).toBeTruthy();
  await page.goto("/");
  await page.getByLabel("Outline title").waitFor({ timeout: 15_000 });
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("button", { name: "Account", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Admin", exact: true })).toHaveCount(0);
});

test("admin dashboard fits a mobile viewport without page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "Admin", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Admin", exact: true })).toBeVisible();
  const metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
});
