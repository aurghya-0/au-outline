import { expect, test } from "./fixtures";
import { configureSync, openApp, startEmptyOutline } from "./helpers";

test("shares a node through a public read-only URL", async ({ browser, page }) => {
  await openApp(page);
  await page.getByLabel("Outline title").fill("Public doc");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Outside secret");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Shared root");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Child A");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Grandchild");
  await page.keyboard.press("Tab");
  await page.getByLabel("Outline title").click();
  await expect(page.locator('[data-testid="outline-row"]')).toHaveCount(4);
  await configureSync(page);
  await expect(page.getByTestId("sync-status")).toHaveText(/Synced/, { timeout: 10_000 });

  const rootRow = page.locator('[data-testid="outline-row"]').filter({ hasText: "Shared root" });
  await rootRow.getByRole("button", { name: "Open node page" }).click();
  await expect(page.getByLabel("Page title")).toHaveValue("Shared root");

  await page.getByRole("button", { name: "Share node publicly" }).click();
  const dialog = page.getByRole("dialog", { name: "Share node" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Create public link" }).click();
  const linkInput = dialog.getByLabel("Public link");
  await expect(linkInput).toBeVisible();
  const shareUrl = await linkInput.inputValue();
  expect(shareUrl).toMatch(/\/share\/[A-Za-z0-9_-]+$/);
  const token = shareUrl.split("/share/")[1]!;

  const snapshotRes = await page.request.get(`/api/public/shares/${token}`);
  expect(snapshotRes.status()).toBe(200);
  const snapshotText = await snapshotRes.text();
  expect(snapshotText).toContain("Shared root");
  expect(snapshotText).toContain("Child A");
  expect(snapshotText).toContain("Grandchild");
  expect(snapshotText).not.toContain("Outside secret");

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();

  const ctx = await browser.newContext();
  const publicPage = await ctx.newPage();
  await publicPage.goto(shareUrl);
  await expect(publicPage.locator(".public-share-page")).toBeVisible();
  await expect(publicPage.locator(".public-share-view-badge")).toHaveText("View only");
  const sheet = publicPage.locator(".public-share-sheet");
  await expect(sheet).toContainText("Shared root");
  await expect(sheet).toContainText("Child A");
  await expect(sheet).toContainText("Grandchild");
  await expect(sheet).not.toContainText("Outside secret");
  await expect(publicPage.locator("textarea")).toHaveCount(0);
  await expect(publicPage.locator("input")).toHaveCount(0);
  await publicPage.setViewportSize({ width: 390, height: 844 });
  const overflow = await publicPage.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.locator(".node-page-title-display").click();
  await page.getByLabel("Page title").fill("Shared root updated");
  await page.getByLabel("Page title").press("Tab");
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`/api/public/shares/${token}`);
        return res.ok() ? await res.text() : "";
      },
      { timeout: 10_000 },
    )
    .toContain("Shared root updated");
  await publicPage.reload();
  await expect(publicPage.locator(".public-share-sheet")).toContainText("Shared root updated");

  await page.getByRole("button", { name: "Share node publicly" }).click();
  const dialog2 = page.getByRole("dialog", { name: "Share node" });
  await expect(dialog2.getByLabel("Public link")).toHaveValue(shareUrl);
  await dialog2.getByRole("button", { name: "Revoke public link" }).click();
  await expect(dialog2.getByRole("button", { name: "Create public link" })).toBeVisible();
  await dialog2.getByRole("button", { name: "Done" }).click();
  await expect(dialog2).toBeHidden();

  await publicPage.reload();
  await expect(
    publicPage.getByRole("heading", { name: "This link isn’t available" }),
  ).toBeVisible();
  const revoked = await page.request.get(`/api/public/shares/${token}`);
  expect(revoked.status()).toBe(404);
  await ctx.close();
});
