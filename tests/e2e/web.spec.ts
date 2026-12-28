import { expect, test } from "./fixtures";
import {
  countStoredRecords,
  expectLines,
  loginOnHome,
  openApp,
  openHome,
  readStoredIndex,
  startEmptyOutline,
} from "./helpers";

test("home page gates the web app and sign out returns to the login screen", async ({
  page,
}) => {
  await openHome(page);
  await expect(page.getByRole("heading", { name: "A quiet desk for outlines." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Write first. Sync second." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your desk, everywhere." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Self-host in one command." })).toBeVisible();
  await expect(page.getByText("sudo bash deploy/deploy.sh notes.example.com")).toBeVisible();
  await expect(page.getByLabel("Outline title")).toHaveCount(0);
  await loginOnHome(page);
  await expect(page.getByLabel("Outline title")).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Outlines" })).toContainText("My outline");
  await page.getByLabel("Outline title").fill("Kept across logout");
  await page.getByLabel("Outline title").press("Tab");

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog.getByText(/Signed in as\s+tester/)).toBeVisible();
  await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.locator(".home-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Outline title")).toHaveCount(0);

  await page.reload();
  await expect(page.locator(".home-page")).toBeVisible();
  await expect(page.getByLabel("Outline title")).toHaveCount(0);

  await loginOnHome(page);
  await expect(page.getByLabel("Outline title")).toHaveValue("Kept across logout");
});

test("home page shows product screenshots", async ({ page }) => {
  await openHome(page);
  await page.locator("#desk").scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "The page itself." })).toBeVisible();
  const images = page.locator(".home-shot img");
  await expect(images).toHaveCount(3);
  await expect
    .poll(() =>
      images.evaluateAll((els) =>
        els.map((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0),
      ),
    )
    .toEqual([true, true, true]);
});

test("home page fits a narrow viewport without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await openHome(page);
  const metrics = await page.evaluate(() => ({
    docWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.docWidth).toBeLessThanOrEqual(metrics.innerWidth);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
});

test("web data persists in IndexedDB without localStorage outline or secret storage", async ({
  page,
}) => {
  await openApp(page);
  await page.getByLabel("Outline title").fill("Indexed note");
  await page.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(page);
  await page.keyboard.type("Stored in IndexedDB");
  await page.getByLabel("Outline title").click();
  await expectLines(page, ["Stored in IndexedDB"]);

  await expect.poll(() => countStoredRecords(page)).toBeGreaterThan(0);
  const index = await readStoredIndex(page);
  expect(index.outlines.some((outline) => outline.title === "Indexed note")).toBe(true);

  await page.reload();
  await page.getByLabel("Outline title").waitFor();
  await expect(page.getByLabel("Outline title")).toHaveValue("Indexed note");
  await expectLines(page, ["Stored in IndexedDB"]);

  const localKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("au-outline:")),
  );
  expect(localKeys.filter((key) => key.includes("jounral") || key.includes("journal"))).toEqual([]);
  expect(localKeys).not.toContain("au-outline:token");
  expect(localKeys).not.toContain("au-outline:e2e-key");
  expect(localKeys).not.toContain("au-outline:settings");
  expect(localKeys.some((key) => key.startsWith("au-outline:outline:"))).toBe(false);
});

test("a second tab reports the open-in-another-tab lock and opens after the first closes", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  await openApp(first);
  await first.getByLabel("Outline title").fill("Locked outline");
  await first.getByLabel("Outline title").press("Tab");
  await startEmptyOutline(first);
  await first.keyboard.type("locked note");
  await first.getByLabel("Outline title").click();
  await expectLines(first, ["locked note"]);

  const second = await context.newPage();
  await second.goto("/");
  await expect(second.getByText(/open in another tab/).first()).toBeVisible({ timeout: 10_000 });
  await expect(second.getByLabel("Outline title")).toHaveCount(0);

  await first.close();
  await second.reload();
  await second.getByLabel("Outline title").waitFor({ timeout: 10_000 });
  await expect(second.getByLabel("Outline title")).toHaveValue("Locked outline");
  await expectLines(second, ["locked note"]);
  await context.close();
});
